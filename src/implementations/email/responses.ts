import { Logging } from "@antelopejs/interface-core/logging";
import nodemailer from "nodemailer";
import type SMTPPool from "nodemailer/lib/smtp-pool";
import type {
  BatchEmailMessage,
  BatchEmailMessageResponse,
  EmailResponse,
} from "@antelopejs/interface-email";

import { EMAIL_PREFIX } from "./config";

export const PROVIDER_NAME = "nodemailer";
const SEND_FAILED_CODE = "SEND_FAILED";
const NOT_SUPPORTED_CODE = "NOT_SUPPORTED";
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
  const previewUrl = nodemailer.getTestMessageUrl({ ...info, pending: [] });
  if (previewUrl) {
    Logging.Info(`${EMAIL_PREFIX} Preview: ${previewUrl}`);
  }
}

function getMessageId(info: SMTPPool.SentMessageInfo): string | undefined {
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
  return info.response
    .replaceAll(NOT_VISIBLE_ASCII, " ")
    .trim()
    .slice(0, SERVER_ANSWER_MAX_LENGTH);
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

export function createSuccessResponse(
  info: SMTPPool.SentMessageInfo,
): EmailResponse {
  const messageId = getMessageId(info);
  if (messageId === undefined) {
    return {
      success: true,
      status: "sent",
      timestamp: new Date(),
      provider: PROVIDER_NAME,
    };
  }
  return {
    success: true,
    status: "sent",
    messageId,
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

export function createFailureResponse(message: string): EmailResponse {
  return {
    success: false,
    status: "failed",
    error: {
      code: SEND_FAILED_CODE,
      message,
      retryable: true,
    },
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

export function createNotSupportedResponse(): EmailResponse {
  return {
    success: false,
    status: "failed",
    error: {
      code: NOT_SUPPORTED_CODE,
      message: TEMPLATE_NOT_SUPPORTED_MESSAGE,
      retryable: false,
    },
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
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
