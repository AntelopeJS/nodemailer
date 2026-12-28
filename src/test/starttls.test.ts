import assert from "node:assert";
import net from "node:net";

import { destroy } from "..";
import { initTransporter, Send } from "../implementations/email";

function isAddressInfo(
  address: ReturnType<net.Server["address"]>,
): address is net.AddressInfo {
  return address !== null && typeof address !== "string";
}

interface PlainSmtpServer {
  port: number;
  commands: string[];
  messageLines: string[];
  openConnections: () => number;
  close: () => Promise<void>;
}

function reply(command: string): string {
  const verb = command.split(" ")[0]?.toUpperCase();
  if (verb === "EHLO") {
    return "250-plain.test\r\n250 AUTH PLAIN LOGIN\r\n";
  }
  if (verb === "AUTH") {
    return "235 Authenticated\r\n";
  }
  if (verb === "DATA") {
    return "354 Go ahead\r\n";
  }
  if (verb === "STARTTLS") {
    return "502 Not implemented\r\n";
  }
  return "250 OK\r\n";
}

function handleSession(
  socket: net.Socket,
  commands: string[],
  messageLines: string[],
): void {
  let buffer = "";
  let inData = false;
  socket.write("220 plain.test ESMTP\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let end = buffer.indexOf("\r\n");
    while (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (inData) {
        inData = line !== ".";
        if (inData) {
          messageLines.push(line);
        } else {
          socket.write("250 Queued\r\n");
        }
      } else {
        commands.push(line);
        inData = line.toUpperCase() === "DATA";
        socket.write(reply(line));
      }
      end = buffer.indexOf("\r\n");
    }
  });
  socket.on("error", () => socket.destroy());
}

async function startPlainSmtpServer(): Promise<PlainSmtpServer> {
  const commands: string[] = [];
  const messageLines: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    handleSession(socket, commands, messageLines);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(isAddressInfo(address));
  const { port } = address;
  return {
    port,
    commands,
    messageLines,
    openConnections: () => sockets.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}

function authCommands(server: PlainSmtpServer): string[] {
  return server.commands.filter((command) => /^AUTH\b/i.test(command));
}

async function sendWithAuth(
  server: PlainSmtpServer,
  extraConfig: { requireTLS?: boolean } = {},
) {
  await initTransporter({
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    auth: { user: "smtp-user", pass: "smtp-secret" },
    ...extraConfig,
  });
  return Send({
    from: "sender@example.com",
    to: "to@example.com",
    subject: "STARTTLS",
    text: "body",
  });
}

describe("SMTP session without STARTTLS", () => {
  let server: PlainSmtpServer;

  beforeEach(async () => {
    server = await startPlainSmtpServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it("refuses to authenticate in clear text when auth is set", async () => {
    const result = await sendWithAuth(server);

    assert.equal(result.success, false);
    assert.deepStrictEqual(authCommands(server), []);
  });

  it("authenticates in clear text only when requireTLS is false", async () => {
    const result = await sendWithAuth(server, { requireTLS: false });

    assert.equal(result.success, true);
    assert.equal(authCommands(server).length, 1);
  });
});

const DISPLAY_NAMES: [string, string, string][] = [
  ["accents", "Zoé Müller", "=?UTF-8?Q?Zo=C3=A9_M=C3=BCller?="],
  ["an apostrophe", "Pat O'Neil", `"Pat O'Neil"`],
  ["a comma", "Doe, John", '"Doe, John"'],
  ["angle brackets", "Ann <x@other.example>", '"Ann <x@other.example>"'],
  ["double quotes", 'Bob "Bo" Lee', String.raw`"Bob \"Bo\" Lee"`],
  [
    "double quotes around an address",
    'x" <x@other.example>, "y',
    String.raw`"x\" <x@other.example>, \"y"`,
  ],
  ["a trailing backslash", "x\\", String.raw`"x\\"`],
  [
    "a line break",
    "x\r\nBcc: x@other.example",
    "=?UTF-8?Q?x=0D=0ABcc=3A_x=40other=2Eexample?=",
  ],
  [
    "a line break and double quotes",
    'x"\r\nBcc: <x@other.example>, "y',
    "=?UTF-8?Q?x=22=0D=0ABcc=3A_=3Cx=40other=2Eexample?= =?UTF-8?Q?=3E=2C_=22y?=",
  ],
];

describe("Message the SMTP server receives", () => {
  let server: PlainSmtpServer;

  beforeEach(async () => {
    server = await startPlainSmtpServer();
    await initTransporter({
      host: "127.0.0.1",
      port: server.port,
      secure: false,
    });
  });

  afterEach(async () => {
    destroy();
    await server.close();
  });

  function recipients(): string[] {
    return server.commands.filter((command) => command.startsWith("RCPT TO"));
  }

  it("carries the envelope, the headers and the text of the mail", async () => {
    const result = await Send({
      from: { email: "sender@example.com", name: "Sender" },
      to: { email: "to@example.com", name: "Doe, John" },
      bcc: "hidden@example.com",
      subject: "Order 42",
      text: "Your order has shipped.",
    });

    assert.equal(result.success, true);
    assert.ok(server.commands.includes("MAIL FROM:<sender@example.com>"));
    assert.deepStrictEqual(recipients(), [
      "RCPT TO:<to@example.com>",
      "RCPT TO:<hidden@example.com>",
    ]);
    assert.ok(
      server.messageLines.includes("From: Sender <sender@example.com>"),
    );
    assert.ok(server.messageLines.includes('To: "Doe, John" <to@example.com>'));
    assert.ok(server.messageLines.includes("Subject: Order 42"));
    assert.ok(server.messageLines.includes("Your order has shipped."));
    assert.ok(!server.messageLines.join("\n").includes("hidden@example.com"));
  });

  const DECOY_RECIPIENTS: [string, string, string][] = [
    [
      "a quoted local part",
      '"x@other.example y"@example.com',
      'RCPT TO:<"x@other.example y"@example.com>',
    ],
    [
      "a nested comment",
      "(a (b) x@other.example) to@example.com",
      "RCPT TO:<to@example.com>",
    ],
  ];
  for (const [label, to, command] of DECOY_RECIPIENTS) {
    it(`never delivers to an address that only appears in ${label}`, async () => {
      await Send({
        from: "sender@example.com",
        to,
        subject: "Decoy",
        text: "body",
      });

      assert.deepStrictEqual(recipients(), [command]);
    });
  }

  it("fails when an address object reaches several recipients, or a string that lists them does not", async () => {
    await Send({
      from: "sender@example.com",
      to: "a@example.com, b@example.com",
      cc: { email: "c@example.com, x@other.example" },
      bcc: [{ email: "d@example.com, y@other.example" }],
      subject: "One address",
    });

    assert.deepStrictEqual(recipients(), [
      "RCPT TO:<a@example.com>",
      "RCPT TO:<b@example.com>",
      'RCPT TO:<"c@example.com, x"@other.example>',
      'RCPT TO:<"d@example.com, y"@other.example>',
    ]);
  });

  function header(name: string): string | undefined {
    return server.messageLines
      .join("\n")
      .replaceAll(/\n(?=[ \t])/g, "")
      .split("\n")
      .find((line) => line.startsWith(`${name}: `));
  }

  for (const [label, name, encodedName] of DISPLAY_NAMES) {
    it(`keeps a display name with ${label} out of the recipients`, async () => {
      await Send({
        from: { email: "sender@example.com", name },
        to: [{ email: "to@example.com", name }, "second@example.com"],
        cc: { email: "cc@example.com", name },
        bcc: [{ email: "hidden@example.com", name }],
        replyTo: { email: "reply@example.com", name },
        subject: "Display name",
        text: "body",
      });

      assert.deepStrictEqual(recipients(), [
        "RCPT TO:<to@example.com>",
        "RCPT TO:<second@example.com>",
        "RCPT TO:<cc@example.com>",
        "RCPT TO:<hidden@example.com>",
      ]);
      assert.deepStrictEqual(
        server.commands.filter((command) => command.startsWith("MAIL FROM")),
        ["MAIL FROM:<sender@example.com>"],
      );
      assert.deepStrictEqual(
        ["From", "To", "Cc", "Bcc", "Reply-To"].map(header),
        [
          `From: ${encodedName} <sender@example.com>`,
          `To: ${encodedName} <to@example.com>, second@example.com`,
          `Cc: ${encodedName} <cc@example.com>`,
          undefined,
          `Reply-To: ${encodedName} <reply@example.com>`,
        ],
      );
    });
  }
});

function waitForClose(server: PlainSmtpServer): Promise<void> {
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (server.openConnections() === 0) {
        clearInterval(poll);
        resolve();
      }
    }, 5);
  });
}

describe("SMTP connection reuse", () => {
  let server: PlainSmtpServer;

  beforeEach(async () => {
    server = await startPlainSmtpServer();
  });

  afterEach(async () => {
    destroy();
    await server.close();
  });

  it("sends consecutive messages over one SMTP session", async () => {
    const first = await sendWithAuth(server, { requireTLS: false });
    const second = await Send({
      from: "sender@example.com",
      to: "to@example.com",
      subject: "Second",
      text: "body",
    });

    assert.equal(first.success, true);
    assert.equal(second.success, true);
    assert.equal(authCommands(server).length, 1);
    assert.equal(server.openConnections(), 1);
  });

  it("closes the SMTP session when the module is destroyed", async () => {
    await sendWithAuth(server, { requireTLS: false });
    assert.equal(server.openConnections(), 1);

    destroy();
    await waitForClose(server);

    assert.equal(server.openConnections(), 0);
  });
});

describe("SMTP server that drops every connection", () => {
  let connections = 0;
  let server: net.Server;
  let port: number;

  beforeEach(async () => {
    connections = 0;
    server = net.createServer((socket) => {
      connections += 1;
      socket.on("error", () => socket.destroy());
      socket.destroy();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert(isAddressInfo(address));
    port = address.port;
  });

  afterEach(async () => {
    destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function sendWith(extra: { maxRequeues?: number }) {
    await initTransporter({
      host: "127.0.0.1",
      port,
      secure: false,
      ...extra,
    });
    return Send({
      from: "sender@example.com",
      to: "to@example.com",
      subject: "Dropped",
      text: "body",
    });
  }

  it("fails the send after the default number of requeues", async () => {
    const result = await sendWith({});

    assert.equal(result.success, false);
    assert.equal(connections, 4);
  });

  it("fails the send after the configured number of requeues", async () => {
    const result = await sendWith({ maxRequeues: 1 });

    assert.equal(result.success, false);
    assert.equal(connections, 2);
  });
});
