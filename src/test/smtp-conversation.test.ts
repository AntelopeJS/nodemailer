import assert from "node:assert";
import net from "node:net";
import path from "node:path";

import { createRuntime, type EmbeddedModuleConfig } from "@antelopejs/core";
import { Logging } from "@antelopejs/interface-core/logging";
import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import sinon, { type SinonSandbox } from "sinon";

import { destroy } from "..";
import { initTransporter, Send } from "../implementations/email";

const SMTP_HOST = "smtp.example.com";
const SMTP_PORT = 587;
const TO_EMAIL = "to@example.com";
const MESSAGE_ID = "<message-id-123@example.com>";
const SHORT_WAIT_MS = 150;
const PROMPT_FAILURE_MS = 5_000;

function isAddressInfo(
  address: ReturnType<net.Server["address"]>,
): address is net.AddressInfo {
  return address !== null && typeof address !== "string";
}

interface SilentServer {
  port: number;
  close: () => Promise<void>;
}

type Session = (socket: net.Socket) => void;

/** A server that says nothing at all once the connection is open. */
const neverGreets: Session = () => {};

/** A server that plays its part until the message body ends, then never answers. */
const silentAfterData: Session = (socket) => {
  let buffer = "";
  let inData = false;
  socket.write("220 silent.test ESMTP\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let end = buffer.indexOf("\r\n");
    while (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!inData) {
        inData = line.toUpperCase() === "DATA";
        socket.write(inData ? "354 Go ahead\r\n" : "250 OK\r\n");
      }
      end = buffer.indexOf("\r\n");
    }
  });
};

async function startServer(session: Session): Promise<SilentServer> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    session(socket);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(isAddressInfo(address));
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}

async function timedSend(
  server: SilentServer,
  timeouts: { greetingTimeout?: number; socketTimeout?: number },
) {
  await initTransporter({
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    maxRequeues: 0,
    ...timeouts,
  });
  const startedAt = Date.now();
  const result = await Send({
    from: "sender@example.com",
    to: TO_EMAIL,
    subject: "Silent server",
    text: "body",
  });
  return { result, elapsedMs: Date.now() - startedAt };
}

describe("SMTP server that stops answering", () => {
  let server: SilentServer;

  afterEach(async () => {
    destroy();
    await server.close();
  });

  it("fails the send after greetingTimeout when the server never greets", async () => {
    server = await startServer(neverGreets);

    const { result, elapsedMs } = await timedSend(server, {
      greetingTimeout: SHORT_WAIT_MS,
    });

    assert.equal(result.success, false);
    assert.ok(
      elapsedMs < PROMPT_FAILURE_MS,
      `the send took ${elapsedMs} ms: greetingTimeout did not reach the transport`,
    );
  });

  it("fails the send after socketTimeout when the server goes silent after the message body", async () => {
    server = await startServer(silentAfterData);

    const { result, elapsedMs } = await timedSend(server, {
      socketTimeout: SHORT_WAIT_MS,
    });

    assert.equal(result.success, false);
    assert.ok(
      elapsedMs < PROMPT_FAILURE_MS,
      `the send took ${elapsedMs} ms: socketTimeout did not reach the transport`,
    );
  });
});

const DEFAULT_CONFIG = { host: SMTP_HOST, port: SMTP_PORT, secure: false };
const TIMEOUT_KEYS = [
  "connectionTimeout",
  "greetingTimeout",
  "socketTimeout",
] as const;

async function startModule(module: EmbeddedModuleConfig): Promise<void> {
  const root = path.resolve(__dirname, "..", "..");
  await createRuntime({
    modules: { nodemailer: { ...module, path: root } },
    logging: { enabled: false },
  }).start();
}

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

  function transportWaits(
    createTransport: ReturnType<typeof stubCreateTransport>,
  ): unknown[] {
    const options = createTransport.getCall(0)?.args[0];
    assert.ok(
      options &&
        "connectionTimeout" in options &&
        "greetingTimeout" in options &&
        "socketTimeout" in options,
      "Expected the three timeouts in the transport options",
    );
    return [
      options.connectionTimeout,
      options.greetingTimeout,
      options.socketTimeout,
    ];
  }

  it("bounds the three waits when the config names none", async () => {
    const createTransport = stubCreateTransport();

    await startModule({ config: DEFAULT_CONFIG });

    assert.deepStrictEqual(
      transportWaits(createTransport),
      [10_000, 10_000, 30_000],
    );
  });

  it("passes configured waits to the transport", async () => {
    const createTransport = stubCreateTransport();

    await startModule({
      config: {
        ...DEFAULT_CONFIG,
        connectionTimeout: 1_000,
        greetingTimeout: 2_000,
        socketTimeout: 3_000,
      },
    });

    assert.deepStrictEqual(
      transportWaits(createTransport),
      [1_000, 2_000, 3_000],
    );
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

function sentInfo(
  messageId: string,
  response: string,
): SMTPTransport.SentMessageInfo {
  return {
    envelope: { from: "sender@example.com", to: [TO_EMAIL] },
    messageId,
    accepted: [TO_EMAIL],
    rejected: [],
    pending: [],
    response,
  };
}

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

    const result = await Send({ to: TO_EMAIL, subject: "Log", text: "body" });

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
