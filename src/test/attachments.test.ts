import assert from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type {
  Attachment,
  EmailParams,
  EmailResponse,
} from "@antelopejs/interface-email";

import { destroy } from "..";
import { initTransporter, Send } from "../implementations/email";

const FILE_CONTENT = "file-content-4711";
const END_OF_MESSAGE = "\r\n.\r\n";

function isAddressInfo(
  address: ReturnType<net.Server["address"]>,
): address is net.AddressInfo {
  return address !== null && typeof address !== "string";
}

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(isAddressInfo(address));
  return address.port;
}

/** An SMTP server that keeps each message it takes. */
class Mailbox {
  readonly messages: string[] = [];
  readonly server = net.createServer((socket) => {
    let received = "";
    let isData = false;
    socket.on("error", () => socket.destroy());
    socket.write("220 mailbox.test ESMTP\r\n");
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      const end = isData ? END_OF_MESSAGE : "\r\n";
      if (!received.endsWith(end)) {
        return;
      }
      if (isData) {
        isData = false;
        this.messages.push(received);
        socket.write("250 OK\r\n");
      } else {
        isData = received.toUpperCase() === "DATA\r\n";
        socket.write(isData ? "354 Go ahead\r\n" : "250 OK\r\n");
      }
      received = "";
    });
  });
}

describe("What the SMTP server receives", () => {
  let mailbox: Mailbox;
  let files: http.Server;
  let origin: string;
  let requested: (string | undefined)[];

  beforeEach(async () => {
    mailbox = new Mailbox();
    requested = [];
    files = http.createServer((request, response) => {
      requested.push(request.url);
      if (request.url === "/moved.txt") {
        response.writeHead(302, { location: "/file.txt" });
      }
      response.end(FILE_CONTENT);
    });
    origin = `http://127.0.0.1:${await listen(files)}`;
    await initTransporter({
      host: "127.0.0.1",
      port: await listen(mailbox.server),
      secure: false,
    });
  });

  afterEach(() => {
    destroy();
    files.close();
    mailbox.server.close();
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
    assert.equal(mailbox.messages.length, 1);
    assert.ok(
      mailbox.messages[0]?.includes(Buffer.from(content).toString("base64")),
      "the message does not hold the attachment",
    );
  }

  function assertNothingSent(response: EmailResponse, reason: RegExp): void {
    assert.equal(response.success, false);
    assert.match(response.error?.message ?? "", reason);
    assert.equal(mailbox.messages.length, 0);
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
