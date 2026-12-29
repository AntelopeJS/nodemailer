import assert from "node:assert";

import { Logging } from "@antelopejs/interface-core/logging";
import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import sinon, { type SinonSandbox } from "sinon";

import { initTransporter, Send } from "../implementations/email";
import { sentInfo, startModule } from "./helpers";

const SMTP_HOST = "smtp.example.com";
const SMTP_PORT = 587;
const TO_EMAIL = "to@example.com";
const MESSAGE_ID = "<message-id-123@example.com>";
const DEFAULT_CONFIG = { host: SMTP_HOST, port: SMTP_PORT, secure: false };
const TIMEOUT_KEYS = [
  "connectionTimeout",
  "greetingTimeout",
  "socketTimeout",
] as const;

describe("SMTP timeouts configuration", () => {
  let sandbox: SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  function stubCreateTransport() {
    const transporter = nodemailer.createTransport(DEFAULT_CONFIG);
    return sandbox.stub(nodemailer, "createTransport").returns(transporter);
  }

  it("bounds the three waits when the config names none", async () => {
    const createTransport = stubCreateTransport();

    await startModule({ config: DEFAULT_CONFIG });

    sinon.assert.calledWithMatch(createTransport, {
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
  });

  it("passes configured waits to the transport", async () => {
    const createTransport = stubCreateTransport();

    const waits = {
      connectionTimeout: 1_000,
      greetingTimeout: 2_000,
      socketTimeout: 3_000,
    };

    await startModule({ config: { ...DEFAULT_CONFIG, ...waits } });

    sinon.assert.calledWithMatch(createTransport, waits);
  });

  for (const key of TIMEOUT_KEYS) {
    it(`refuses a ${key} that is zero, negative or not an integer`, async () => {
      for (const value of [0, -1, 1.5, "1000"]) {
        await assert.rejects(
          () => startModule({ config: { ...DEFAULT_CONFIG, [key]: value } }),
          {
            errors: [
              new Error(
                `[Email] Invalid config: ${key} must be a positive integer`,
              ),
            ],
          },
        );
      }
    });
  }
});

function sentInfoWithoutIdOrAnswer(): SMTPTransport.SentMessageInfo {
  const info = sentInfo("", "");
  Reflect.deleteProperty(info, "messageId");
  Reflect.deleteProperty(info, "response");
  return info;
}

describe("Acceptance log line", () => {
  let sandbox: SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  async function loggedLinesFor(
    info: SMTPTransport.SentMessageInfo,
  ): Promise<string[]> {
    const transporter = nodemailer.createTransport(DEFAULT_CONFIG);
    sandbox.stub(transporter, "sendMail").resolves(info);
    sandbox.stub(nodemailer, "createTransport").returns(transporter);
    sandbox.stub(nodemailer, "getTestMessageUrl").returns(false);
    const logged = sandbox.stub(Logging, "Info");
    await initTransporter(DEFAULT_CONFIG);

    const result = await Send({
      from: "sender@example.com",
      to: TO_EMAIL,
      subject: "Log",
      text: "body",
    });

    assert.equal(result.success, true);
    return logged.getCalls().map((call) => String(call.args[0]));
  }

  it("logs the Message-ID, the elapsed time and the server's answer, without the recipient", async () => {
    const lines = await loggedLinesFor(
      sentInfo(
        MESSAGE_ID,
        "250 2.0.0 OK: queued as <relay-queue-id@relay.example>",
      ),
    );

    assert.equal(lines.length, 1);
    assert.match(
      lines[0] ?? "",
      /^\[Email\] <message-id-123@example\.com> accepted by the SMTP server in \d+ ms: 250 2\.0\.0 OK: queued as <relay-queue-id@relay\.example>$/,
    );
    assert.ok(!lines[0]?.includes(TO_EMAIL));
  });

  it("keeps a multi-line answer on one line and cuts a long one", async () => {
    const lines = await loggedLinesFor(
      sentInfo(MESSAGE_ID, `250-first\r\n250 second\u0007 ${"x".repeat(400)}`),
    );

    const answer = (lines[0] ?? "").split(" ms: ")[1] ?? "";
    assert.ok(answer.startsWith("250-first 250 second x"));
    assert.equal(answer.length, 200);
  });

  it("still reports a sent message when the transport gives no id and no answer", async () => {
    const lines = await loggedLinesFor(sentInfoWithoutIdOrAnswer());

    assert.match(
      lines[0] ?? "",
      /^\[Email\] a message accepted by the SMTP server in \d+ ms: no answer text$/,
    );
  });
});
