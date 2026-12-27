import { buffer } from "node:stream/consumers";

import type { SendMailOptions } from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import fetch from "nodemailer/lib/fetch";
import { parseDataURI } from "nodemailer/lib/shared";
import type {
  Attachment,
  EmailAddress,
  EmailParams,
  EmailPriority,
} from "@antelopejs/interface-email";

import { getDefaultFrom } from "./transporter";

const REFERENCE_SEPARATOR = " ";
const UNKNOWN_RECIPIENT = "unknown-recipient";
const WEB_URL = /^https?:\/\//i;
const DATA_URL = /^data:/i;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_CLIENT_ERROR_MAX = 499;
/** Request Timeout and Too Many Requests: the client errors that a later request may not get. */
const PASSING_CLIENT_ERRORS = new Set([408, 429]);
const MESSAGE_TEXTS = [
  "html",
  "inReplyTo",
  "messageId",
  "priority",
  "subject",
  "text",
] as const;
const ATTACHMENT_TEXTS = [
  "cid",
  "contentType",
  "encoding",
  "filename",
  "path",
  "url",
] as const;

type NodemailerAddress = string | { name: string; address: string };
type NodemailerAttachment = NonNullable<SendMailOptions["attachments"]>[number];
type AttachmentFields = Partial<
  Record<(typeof ATTACHMENT_TEXTS)[number], string>
> & {
  content?: Buffer | string;
};
type AttachmentSource = Pick<
  NodemailerAttachment,
  "content" | "contentType" | "encoding" | "path"
>;

/** A message that fails the same way each time it is sent. */
export class UnsendableError extends Error {}

/** Puts `own` over `defaults`. A field that `own` leaves `undefined` keeps its default. */
export function overrideDefaults<Fields extends object>(
  defaults: Partial<Fields> | undefined,
  own: Fields,
): Fields {
  const given = Object.entries(own).filter(([, value]) => value !== undefined);
  return { ...own, ...defaults, ...Object.fromEntries(given) };
}

function isAddressString(address: EmailAddress): address is string {
  return typeof address === "string";
}

function formatAddress(address: EmailAddress): NodemailerAddress {
  if (isAddressString(address)) {
    return address;
  }
  return address.name
    ? { name: address.name, address: address.email }
    : address.email;
}

/** Nodemailer sends a message whose sender holds no address, such as a bare name, from the null sender. */
function holdsAddress(sender: NodemailerAddress): boolean {
  const text = isText(sender) ? sender : sender.address;
  return addressparser(text, { flatten: true }).some(({ address }) => address);
}

function formatRequiredAddresses(
  addresses: EmailAddress | EmailAddress[],
): NodemailerAddress | NodemailerAddress[] {
  if (Array.isArray(addresses)) {
    return addresses.map(formatAddress);
  }
  return formatAddress(addresses);
}

function formatOptionalAddresses(
  addresses: EmailAddress | EmailAddress[] | undefined,
): NodemailerAddress | NodemailerAddress[] | undefined {
  if (!addresses) {
    return undefined;
  }
  return formatRequiredAddresses(addresses);
}

export function getFirstRecipient(to: EmailAddress | EmailAddress[]): string {
  const firstRecipient = Array.isArray(to) ? to[0] : to;
  if (!firstRecipient) {
    return UNKNOWN_RECIPIENT;
  }
  return isAddressString(firstRecipient)
    ? firstRecipient
    : firstRecipient.email;
}

export function isText(value: Buffer | NodemailerAddress): value is string {
  return typeof value === "string";
}

/** Refuses what an untyped caller can pass in the place of a text. Nodemailer reads an object there as an instruction, such as a file to open or a header to write as it is. */
function checkText(value: string | undefined, field: string): void {
  if (value && !isText(value)) {
    throw new UnsendableError(`${field} must be a string`);
  }
}

function checkAttachment(attachment: AttachmentFields): void {
  for (const field of ATTACHMENT_TEXTS) {
    checkText(attachment[field], `attachments: ${field}`);
  }
  const { content } = attachment;
  if (content && !isText(content) && !Buffer.isBuffer(content)) {
    throw new UnsendableError(
      "attachments: content must be a string or a Buffer",
    );
  }
}

/** Tells whether the same URL would fail again: it is no web address, or the host refused the request itself. */
function isPermanentFailure(
  url: string,
  statusCode: number | undefined,
): boolean {
  if (statusCode === undefined) {
    return !WEB_URL.test(url);
  }
  return (
    statusCode >= HTTP_CLIENT_ERROR_MIN &&
    statusCode <= HTTP_CLIENT_ERROR_MAX &&
    !PASSING_CLIENT_ERRORS.has(statusCode)
  );
}

/** Downloads an attachment with Nodemailer's own client and limits. It takes http and https only, and follows no redirect, so the file comes from the host the caller named. */
async function download(filename: string, url: string): Promise<Buffer> {
  const response = fetch(url, { maxRedirects: 0 });
  try {
    return await buffer(response);
  } catch (cause) {
    const message = `Attachment "${filename}" could not be downloaded: ${cause instanceof Error ? cause.message : String(cause)}`;
    throw isPermanentFailure(url, response.statusCode)
      ? new UnsendableError(message, { cause })
      : new Error(message, { cause });
  }
}

/** Decodes a data URL here: Nodemailer sends an empty file for one that is malformed or over 50 MiB. */
function readDataUrl(filename: string, url: string): AttachmentSource {
  const parsed = parseDataURI(url);
  if (!parsed) {
    throw new UnsendableError(
      `Attachment "${filename}" holds a data URL with no comma before its data`,
    );
  }
  return { content: parsed.data, contentType: parsed.contentType };
}

async function readSource(
  filename: string,
  { content, encoding, path, url }: AttachmentFields,
): Promise<AttachmentSource> {
  if (content !== undefined) {
    return encoding && isText(content) ? { content, encoding } : { content };
  }
  const address = path || url;
  if (!address) {
    throw new UnsendableError(
      `Attachment "${filename}" has no content, path or url`,
    );
  }
  if (DATA_URL.test(address)) {
    return readDataUrl(filename, address);
  }
  if (path && !WEB_URL.test(path)) {
    return { path };
  }
  return { content: await download(filename, address) };
}

async function mapAttachment(
  attachment: Attachment,
): Promise<NodemailerAttachment> {
  checkAttachment(attachment);
  const { filename, contentType, cid } = attachment;
  return {
    filename,
    ...(await readSource(filename, attachment)),
    ...(contentType && { contentType }),
    ...(cid && { cid }),
  };
}

function mapPriority(
  priority: EmailPriority | undefined,
): SendMailOptions["priority"] {
  return priority;
}

function normalizeReferences(
  references: EmailParams["references"],
): string | undefined {
  if (!references) {
    return undefined;
  }
  if (Array.isArray(references)) {
    return references.join(REFERENCE_SEPARATOR);
  }
  return references;
}

function assignMailOption<Key extends keyof SendMailOptions>(
  mailOptions: SendMailOptions,
  key: Key,
  value: SendMailOptions[Key] | undefined,
): void {
  if (value !== undefined) {
    mailOptions[key] = value;
  }
}

export async function buildMailOptions(
  params: EmailParams,
): Promise<SendMailOptions> {
  for (const field of MESSAGE_TEXTS) {
    checkText(params[field], field);
  }
  const references = normalizeReferences(params.references);
  checkText(references, "references");

  const mailOptions: SendMailOptions = {
    to: formatRequiredAddresses(params.to),
    subject: params.subject,
  };

  const fromAddress = params.from
    ? formatAddress(params.from)
    : getDefaultFrom();
  if (!fromAddress || !holdsAddress(fromAddress)) {
    throw new UnsendableError(
      "The message has no sender: set from, or defaults.from in the module config",
    );
  }

  assignMailOption(mailOptions, "from", fromAddress);
  assignMailOption(mailOptions, "cc", formatOptionalAddresses(params.cc));
  assignMailOption(mailOptions, "bcc", formatOptionalAddresses(params.bcc));
  assignMailOption(
    mailOptions,
    "replyTo",
    formatOptionalAddresses(params.replyTo),
  );
  assignMailOption(mailOptions, "text", params.text);
  assignMailOption(mailOptions, "html", params.html);
  assignMailOption(mailOptions, "priority", mapPriority(params.priority));
  assignMailOption(mailOptions, "messageId", params.messageId);
  assignMailOption(mailOptions, "inReplyTo", params.inReplyTo);
  assignMailOption(mailOptions, "references", references);

  if (params.attachments && params.attachments.length > 0) {
    assignMailOption(
      mailOptions,
      "attachments",
      await Promise.all(params.attachments.map(mapAttachment)),
    );
  }

  return mailOptions;
}
