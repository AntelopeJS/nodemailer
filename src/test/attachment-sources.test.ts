import assert from "node:assert";
import http from "node:http";

import type { Attachment, EmailResponse } from "@antelopejs/interface-email";

import { Send } from "../implementations/email";
import { listen, useScriptedServer } from "./scripted-server";

type Source = Record<string, string | undefined>;

/** Sends one attachment, with fields that an untyped caller can leave out or `undefined`. */
function send(source: Source): Promise<EmailResponse> {
  const attachment: Attachment = { filename: "a.txt", path: "" };
  Reflect.deleteProperty(attachment, "path");
  Object.assign(attachment, source);
  return Send({
    from: "sender@example.com",
    to: "to@example.com",
    subject: "Attachment",
    text: "body",
    attachments: [attachment],
  });
}

describe("Source of an attachment", () => {
  useScriptedServer();

  it("fails when a download that cannot succeed is reported as retryable, or one that can is not", async () => {
    const files = http.createServer((request, response) => {
      response.writeHead(Number(request.url?.slice(1))).end();
    });
    const origin = `http://127.0.0.1:${await listen(files)}`;

    const advice: (boolean | undefined)[] = [];
    for (const url of [
      `${origin}/404`,
      `${origin}/429`,
      `${origin}/503`,
      "ftp://127.0.0.1/a.txt",
    ]) {
      const { error } = await send({ url });
      advice.push(error?.retryable);
    }
    files.close();

    assert.deepEqual(advice, [false, true, true, false]);
  });
});
