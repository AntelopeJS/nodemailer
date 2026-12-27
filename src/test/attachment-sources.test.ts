import assert from "node:assert";
import http from "node:http";

import type { Attachment, EmailResponse } from "@antelopejs/interface-email";

import { Send } from "../implementations/email";
import { listen, useScriptedServer } from "./scripted-server";

const FILE_CONTENT = "file-content-4711";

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
  const server = useScriptedServer();

  const sources: [string, Source][] = [
    ["a text content with no encoding", { content: FILE_CONTENT }],
    [
      "a data URL beside an undefined path",
      { path: undefined, url: `data:text/plain,${FILE_CONTENT}` },
    ],
  ];
  for (const [label, source] of sources) {
    it(`fails when ${label} arrives as an empty file`, async () => {
      await send(source);

      const encoded = Buffer.from(FILE_CONTENT).toString("base64");
      assert.ok(server().deliveries[0]?.body.includes(encoded));
    });
  }

  it("fails when a data URL over 50 MiB arrives as an empty file", async () => {
    const encoded = Buffer.alloc(39_321_603, FILE_CONTENT).toString("base64");

    await send({ url: `data:text/plain;base64,${encoded}` });

    assert.ok(server().deliveries[0]?.body.includes(encoded.slice(0, 70)));
  });

  const missing: [string, Source][] = [
    ["no source", {}],
    ["an undefined path", { path: undefined }],
    ["an undefined content", { content: undefined, encoding: "base64" }],
    ["a data URL with no comma", { url: "data:text/plain;base64" }],
  ];
  for (const [label, source] of missing) {
    it(`fails when an attachment with ${label} is sent as an empty file`, async () => {
      const response = await send(source);

      assert.equal(response.error?.retryable, false);
      assert.equal(server().deliveries.length, 0);
    });
  }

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
