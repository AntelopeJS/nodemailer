import path from "node:path";

import { createRuntime, type EmbeddedModuleConfig } from "@antelopejs/core";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

const DEFAULT_RECIPIENT = "to@example.com";

export async function startModule(module: EmbeddedModuleConfig): Promise<void> {
  const root = path.resolve(__dirname, "..", "..");
  await createRuntime({
    modules: { nodemailer: { ...module, path: root } },
    logging: { enabled: false },
  }).start();
}

export function sentInfo(
  messageId: string,
  response = "250 OK",
): SMTPTransport.SentMessageInfo {
  return {
    envelope: { from: "sender@example.com", to: [DEFAULT_RECIPIENT] },
    messageId,
    accepted: [DEFAULT_RECIPIENT],
    rejected: [],
    envelopeTime: 1,
    messageTime: 1,
    messageSize: 1,
    response,
  };
}
