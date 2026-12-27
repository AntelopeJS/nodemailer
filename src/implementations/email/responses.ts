import { Logging } from "@antelopejs/interface-core/logging";
import nodemailer, { type NodemailerError } from "nodemailer";
import type SMTPPool from "nodemailer/lib/smtp-pool";
import type {
  BatchEmailMessage,
  BatchEmailMessageResponse,
  BatchEmailResponse,
  EmailError,
  EmailResponse,
  EmailStatus,
} from "@antelopejs/interface-email";

import { EMAIL_PREFIX } from "./config";
import { UnsendableError } from "./mail-options";

export const PROVIDER_NAME = "nodemailer";
const SEND_FAILED_CODE = "SEND_FAILED";
const NOT_SUPPORTED_CODE = "NOT_SUPPORTED";
const PARTIAL_FAILURE_CODE = "PARTIAL_FAILURE";
/** Nodemailer's codes for a message it refuses itself, such as one without a recipient. */
const REFUSED_MESSAGE_CODES = new Set(["EENVELOPE", "EMESSAGE"]);
const TEMPLATE_NOT_SUPPORTED_MESSAGE =
  "Provider templates are not supported by nodemailer. Use inline templates instead.";

interface BatchState {
  failed: number;
  successful: number;
  responses: BatchEmailMessageResponse[];
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function logPreviewUrl(info: SMTPPool.SentMessageInfo): void {
  const previewUrl = nodemailer.getTestMessageUrl(info);
  if (previewUrl) {
    Logging.Info(`${EMAIL_PREFIX} Preview: ${previewUrl}`);
  }
}

export function getMessageId(
  info: SMTPPool.SentMessageInfo,
): string | undefined {
  return Object.hasOwn(info, "messageId") && isString(info.messageId)
    ? info.messageId
    : undefined;
}

const UNNAMED_MESSAGE = "a message";
const NO_SERVER_ANSWER = "no answer text";
const SERVER_ANSWER_MAX_LENGTH = 200;
const NOT_VISIBLE_ASCII = /[^\x21-\x7E]+/g;

function getServerAnswer(info: SMTPPool.SentMessageInfo): string {
  if (!Object.hasOwn(info, "response") || !isString(info.response)) {
    return NO_SERVER_ANSWER;
  }
  return toLogText(info.response);
}

function toLogText(answer: string): string {
  return answer
    .replaceAll(NOT_VISIBLE_ASCII, " ")
    .trim()
    .slice(0, SERVER_ANSWER_MAX_LENGTH);
}

/** Warns that the server took a message but refused some of its recipients, which the response of `Send` cannot say. */
export function logRefusedRecipients(info: SMTPPool.SentMessageInfo): void {
  const refused = info.rejectedErrors ?? [];
  if (refused.length === 0) {
    return;
  }
  const answers = new Set(
    refused.map(({ response, message }) => toLogText(response ?? message)),
  );
  Logging.Warn(
    `${EMAIL_PREFIX} ${getMessageId(info) ?? UNNAMED_MESSAGE} was refused for ${refused.length} of ${info.accepted.length + refused.length} recipients: ${[...answers].join("; ")}`,
  );
}

/** Logs that the SMTP server took a message: its Message-ID, how long the server took and the server's own answer, where a relay gives its queue id. The answer is kept to one line of visible ASCII with single spaces, 200 characters at most. */
export function logAcceptance(
  info: SMTPPool.SentMessageInfo,
  elapsedMs: number,
): void {
  Logging.Info(
    `${EMAIL_PREFIX} ${getMessageId(info) ?? UNNAMED_MESSAGE} accepted by the SMTP server in ${elapsedMs} ms: ${getServerAnswer(info)}`,
  );
}

export function createSuccessResponse(messageId?: string): EmailResponse {
  return {
    success: true,
    status: "sent",
    ...(messageId !== undefined && { messageId }),
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

function createErrorResponse(
  error: EmailError,
  status: EmailStatus = "failed",
): EmailResponse {
  return {
    success: false,
    status,
    error,
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

function isRetryable(error: NodemailerError): boolean {
  if (error instanceof UnsendableError) {
    return false;
  }
  if (error.responseCode !== undefined) {
    return error.permanent !== true;
  }
  return !REFUSED_MESSAGE_CODES.has(error.code ?? "");
}

/** Reports a send that threw. Once the whole message went out, only an answer of the server proves that it was refused: without one, a retry could deliver it twice. */
export function createFailureResponse(
  failure: NodemailerError,
  isBodySent: boolean,
): EmailResponse {
  const code = SEND_FAILED_CODE;
  const { message, responseCode } = failure;
  if (isBodySent && responseCode === undefined) {
    return createErrorResponse(
      {
        code,
        message: `The SMTP server may have accepted the message: ${message}`,
        retryable: false,
      },
      "unknown",
    );
  }
  return createErrorResponse({
    code,
    message,
    retryable: isRetryable(failure),
  });
}

export function createNotSupportedResponse(): EmailResponse {
  return createErrorResponse({
    code: NOT_SUPPORTED_CODE,
    message: TEMPLATE_NOT_SUPPORTED_MESSAGE,
    retryable: false,
  });
}

/** Sums up the messages of one personalized template. A partial failure is not retryable: a retry would send the delivered messages again. */
export function createPersonalizedResponse({
  successful,
  failed,
  total,
  responses,
}: BatchEmailResponse): EmailResponse {
  const failures = responses.filter(({ success }) => !success);
  if (failed === 0) {
    return createSuccessResponse();
  }
  const reasons = failures.map(
    ({ recipient, error }) => `${recipient}: ${error?.message}`,
  );
  return createErrorResponse(
    {
      code: successful > 0 ? PARTIAL_FAILURE_CODE : SEND_FAILED_CODE,
      message: `${failed} of ${total} messages failed. ${reasons.join("; ")}`,
      retryable:
        successful === 0 &&
        failures.every(({ error }) => error?.retryable === true),
    },
    failures.some(({ status }) => status === "unknown") ? "unknown" : "failed",
  );
}

export function createBatchMessageResponse(
  result: EmailResponse,
  message: BatchEmailMessage,
  index: number,
  recipient: string,
): BatchEmailMessageResponse {
  if (message.batchId === undefined) {
    return { ...result, index, recipient };
  }
  return { ...result, batchId: message.batchId, index, recipient };
}

export function createInitialBatchState(): BatchState {
  return {
    failed: 0,
    successful: 0,
    responses: [],
  };
}

export function updateBatchState(
  state: BatchState,
  result: EmailResponse,
): void {
  if (result.success) {
    state.successful += 1;
    return;
  }
  state.failed += 1;
}
