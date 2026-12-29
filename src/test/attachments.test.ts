import assert from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import type {
  Attachment,
  EmailParams,
  EmailResponse,
} from "@antelopejs/interface-email";

import { Send } from "../implementations/email";
import { listen, useScriptedServer } from "./scripted-server";

const FILE_CONTENT = "file-content-4711";

describe("What the SMTP server receives", () => {
  const server = useScriptedServer();
  let files: http.Server;
  let origin: string;
  let requested: (string | undefined)[];

  beforeEach(async () => {
    requested = [];
    files = http.createServer((request, response) => {
      requested.push(request.url);
      if (request.url === "/moved.txt") {
        response.writeHead(302, { location: "/file.txt" });
      }
      response.end(FILE_CONTENT);
    });
    origin = `http://127.0.0.1:${await listen(files)}`;
  });

  afterEach(() => {
    files.close();
  });

  const send = (attachment: Attachment): Promise<EmailResponse> =>
    Send({
      from: "sender@example.com",
      to: "to@example.com",
      subject: "Attachment",
      text: "body",
      attachments: [attachment],
    });

  function assertDelivered(response: EmailResponse, content: string): void {
    assert.equal(response.error?.message, undefined);
    assert.equal(server().deliveries.length, 1);
    assert.ok(
      server().deliveries[0]?.body.includes(
        Buffer.from(content).toString("base64"),
      ),
      "the message does not hold the attachment",
    );
  }

  function assertNothingSent(response: EmailResponse, reason: RegExp): void {
    assert.equal(response.success, false);
    assert.match(response.error?.message ?? "", reason);
    assert.equal(server().deliveries.length, 0);
  }

  it("attaches the file a url names", async () => {
    assertDelivered(
      await send({ filename: "a.txt", url: `${origin}/file.txt` }),
      FILE_CONTENT,
    );
  });

  it("decodes a data URL", async () => {
    assertDelivered(
      await send({ filename: "a.txt", url: "data:text/plain,inline-4711" }),
      "inline-4711",
    );
  });

  it("takes a url as a web address, never as a file name", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "nodemailer-"));
    const file = path.join(folder, "file.txt");
    await writeFile(file, FILE_CONTENT);

    try {
      for (const url of [file, path.relative(".", file), `file://${file}`]) {
        assertNothingSent(
          await send({ filename: "a.txt", url }),
          /^Attachment "a\.txt" could not be downloaded: Unsupported protocol/,
        );
      }
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it("follows no redirect, for a url and for a path that holds a web address", async () => {
    const moved = `${origin}/moved.txt`;

    for (const source of [{ url: moved }, { path: moved }]) {
      assertNothingSent(
        await send({ filename: "a.txt", ...source }),
        /^Attachment "a\.txt" could not be downloaded: /,
      );
    }
    assert.deepEqual(requested, ["/moved.txt", "/moved.txt"]);
  });

  const source = { path: "package.json" };
  const header = { prepared: true, value: "a\r\nX-Added: yes" };
  const file = { filename: "a.txt", content: "YQ==", encoding: "base64" };
  const notText: [string, object][] = [
    ["html", { html: source }],
    ["text", { text: { content: source } }],
    ["subject", { subject: header }],
    ["messageId", { messageId: header }],
    ["inReplyTo", { inReplyTo: header }],
    ["content", { attachments: [{ ...file, content: source }] }],
    ["content", { attachments: [{ filename: "a.txt", content: source }] }],
    ["contentType", { attachments: [{ ...file, contentType: header }] }],
  ];
  for (const [field, values] of notText) {
    it(`refuses ${JSON.stringify(values)}, naming ${field}`, async () => {
      const params: EmailParams = {
        from: "sender@example.com",
        to: "to@example.com",
        subject: "Not text",
        text: "body",
      };
      Object.assign(params, values);

      assertNothingSent(await Send(params), new RegExp(`${field} must be a `));
    });
  }
});
