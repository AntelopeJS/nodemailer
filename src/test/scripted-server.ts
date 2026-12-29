import assert from "node:assert";
import net from "node:net";

import { destroy } from "..";
import { initTransporter } from "../implementations/email";
import type { NodemailerConfig } from "../implementations/email/config";

export const SILENCE = "silence";
export const HANG_UP = "hang up";
export const END_OF_BODY = ".";
export const GREETING = "greeting";

function isAddressInfo(
  address: ReturnType<net.Server["address"]>,
): address is net.AddressInfo {
  return address !== null && typeof address !== "string";
}

export async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(isAddressInfo(address));
  return address.port;
}

export interface TcpServer {
  port: number;
  openConnections: () => number;
  close: () => Promise<void>;
}

export async function startServer(
  session: (socket: net.Socket) => void,
): Promise<TcpServer> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    session(socket);
  });
  const port = await listen(server);
  return {
    port,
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

/** An SMTP server that gives a scripted answer to the lines that start with a key of `answers`. */
export class ScriptedServer {
  answers: Record<string, string> = {};
  readonly deliveries: { to: string[]; body: string }[] = [];
  private readonly server = net.createServer((socket) => this.serve(socket));

  listen(): Promise<number> {
    return listen(this.server);
  }

  close(): void {
    this.server.close();
  }

  private answer(line: string, usual: string): string {
    const script = Object.entries(this.answers).find(([start]) =>
      line.startsWith(start),
    );
    return script ? script[1] : usual;
  }

  private serve(socket: net.Socket): void {
    let to: string[] = [];
    let body: string[] | undefined;
    let buffer = "";
    const reply = (text: string): void => {
      if (text === HANG_UP) {
        socket.destroy();
      } else if (text !== SILENCE) {
        socket.write(`${text}\r\n`);
      }
    };
    const read = (line: string): void => {
      if (body && line !== END_OF_BODY) {
        body.push(line);
      } else if (body) {
        this.deliveries.push({ to, body: body.join("\n") });
        to = [];
        body = undefined;
        reply(this.answer(line, "250 OK"));
      } else if (line === "DATA") {
        body = [];
        reply("354 Go ahead");
      } else {
        const text = this.answer(line, "250 OK");
        const recipient = /^RCPT TO:<(.*)>/.exec(line)?.[1];
        if (recipient !== undefined && text.startsWith("250")) {
          to.push(recipient);
        }
        reply(text);
      }
    };
    socket.on("error", () => socket.destroy());
    reply(this.answer(GREETING, "220 scripted.test ESMTP"));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      lines.forEach(read);
    });
  }
}

/** Starts a server and points the module at it for each test of the suite. */
export function useScriptedServer(
  config: NodemailerConfig = {},
): () => ScriptedServer {
  let server: ScriptedServer;

  beforeEach(async () => {
    server = new ScriptedServer();
    await initTransporter({
      host: "127.0.0.1",
      port: await server.listen(),
      secure: false,
      ...config,
    });
  });

  afterEach(() => {
    destroy();
    server.close();
  });

  return () => server;
}
