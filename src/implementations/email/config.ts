import type SMTPPool from "nodemailer/lib/smtp-pool";
import type nodemailer from "nodemailer";

export const EMAIL_PREFIX = "[Email]";
const ETHEREAL_HOST = "smtp.ethereal.email";
const ETHEREAL_PORT = 587;
const SECURE_PORT = 465;
const MAX_PORT = 65_535;
const DEFAULT_MAX_REQUEUES = 3;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
const DEFAULT_GREETING_TIMEOUT_MS = 10_000;
const DEFAULT_SOCKET_TIMEOUT_MS = 30_000;
const TIMEOUT_KEYS = [
  "connectionTimeout",
  "greetingTimeout",
  "socketTimeout",
] as const;
const FLAGS = new Set([undefined, true, false]);
const NO_AUTH = new Set([undefined, null, false, 0, ""]);

interface NodemailerAuthConfig {
  user: string;
  pass: string;
}

interface NodemailerDefaultsConfig {
  from?: string;
}

export interface NodemailerConfig {
  host?: string;
  port?: number;
  secure?: boolean;
  /** Require STARTTLS. Defaults to true when `auth` holds credentials and the resolved `secure` is false. Set to false to allow clear-text authentication. */
  requireTLS?: boolean;
  /** Times a message is requeued after its SMTP connection closes mid-send, before the send fails. Defaults to 3. A non-negative integer. */
  maxRequeues?: number;
  /** Milliseconds the connection to the SMTP server may take to open and be greeted, before the send fails. Defaults to 10000. A positive integer. */
  connectionTimeout?: number;
  /** Milliseconds to wait for the server's greeting once the connection is open, within what is left of `connectionTimeout`, before the send fails. Defaults to 10000. A positive integer. */
  greetingTimeout?: number;
  /** Milliseconds the server may stay silent during a send before it fails. An idle pooled connection is closed after the same time, or after 4 minutes when that is shorter. Defaults to 30000. A positive integer. */
  socketTimeout?: number;
  auth?: NodemailerAuthConfig;
  defaults?: NodemailerDefaultsConfig;
  ethereal?: boolean;
}

export interface StandardNodemailerConfig extends NodemailerConfig {
  host: string;
  port: number;
  ethereal?: false;
}

interface EtherealNodemailerConfig extends NodemailerConfig {
  ethereal: true;
}

type ResolvedNodemailerConfig =
  | StandardNodemailerConfig
  | EtherealNodemailerConfig;

export type EtherealAccount = Awaited<
  ReturnType<typeof nodemailer.createTestAccount>
>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function createConfigError(message: string): Error {
  return new Error(`${EMAIL_PREFIX} ${message}`);
}

function ensureHost(config: NodemailerConfig): string {
  if (!isNonEmptyString(config.host)) {
    throw createConfigError("Missing required config: host");
  }
  return config.host;
}

function ensurePort({ port }: NodemailerConfig): number {
  if (port === undefined) {
    throw createConfigError("Missing required config: port");
  }
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw createConfigError(
      `Invalid config: port must be an integer from 1 to ${MAX_PORT}`,
    );
  }
  return port;
}

function checkTimeouts(config: NodemailerConfig): void {
  for (const key of TIMEOUT_KEYS) {
    const timeout = config[key];
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1)) {
      throw createConfigError(
        `Invalid config: ${key} must be a positive integer`,
      );
    }
  }
}

function checkFlag(
  config: NodemailerConfig,
  key: "ethereal" | "requireTLS" | "secure",
): void {
  if (!FLAGS.has(config[key])) {
    throw createConfigError(`Invalid config: ${key} must be a boolean`);
  }
}

/** Refuses a module config that breaks `NodemailerConfig`: core passes the operator's config to `construct` without checking it. */
export function CheckConfig(
  config: NodemailerConfig | undefined,
): asserts config is NodemailerConfig {
  if (typeof config !== "object" || config === null) {
    throw createConfigError("Missing configuration");
  }
  checkFlag(config, "ethereal");
  if (config.ethereal === true) {
    return;
  }
  checkFlag(config, "secure");
  checkFlag(config, "requireTLS");
  const { maxRequeues } = config;
  if (
    maxRequeues !== undefined &&
    (!Number.isInteger(maxRequeues) || maxRequeues < 0)
  ) {
    throw createConfigError(
      "Invalid config: maxRequeues must be a non-negative integer",
    );
  }
  checkTimeouts(config);
  const { defaults, auth } = config;
  const from =
    typeof defaults === "object" && defaults !== null
      ? defaults.from
      : undefined;
  if (from !== undefined && typeof from !== "string") {
    throw createConfigError("Invalid config: defaults.from must be a string");
  }
  if (typeof auth === "object" && auth !== null) {
    if (typeof auth.user !== "string" || auth.user === "") {
      throw createConfigError("Missing required config: auth.user");
    }
    if (typeof auth.pass !== "string" || auth.pass === "") {
      throw createConfigError("Missing required config: auth.pass");
    }
  } else if (!NO_AUTH.has(auth)) {
    throw createConfigError("Missing required config: auth.user");
  }
}

export function validateConfig(
  config: NodemailerConfig,
): ResolvedNodemailerConfig {
  if (config.ethereal === true) {
    return { ...config, ethereal: true };
  }

  return {
    ...config,
    host: ensureHost(config),
    port: ensurePort(config),
  };
}

type TransportTimeouts = Required<
  Pick<NodemailerConfig, (typeof TIMEOUT_KEYS)[number]>
>;

/** The waits of one SMTP conversation. Nodemailer's own are 2 minutes to connect and 10 minutes of silence, longer than a caller awaiting `Send` can wait. */
function transportTimeouts(config: NodemailerConfig): TransportTimeouts {
  return {
    connectionTimeout:
      config.connectionTimeout ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    greetingTimeout: config.greetingTimeout ?? DEFAULT_GREETING_TIMEOUT_MS,
    socketTimeout: config.socketTimeout ?? DEFAULT_SOCKET_TIMEOUT_MS,
  };
}

export function buildEtherealTransportOptions(
  account: EtherealAccount,
): SMTPPool.Options {
  return {
    pool: true,
    maxRequeues: DEFAULT_MAX_REQUEUES,
    ...transportTimeouts({}),
    host: ETHEREAL_HOST,
    port: ETHEREAL_PORT,
    secure: false,
    auth: {
      user: account.user,
      pass: account.pass,
    },
  };
}

export function buildStandardTransportOptions(
  config: StandardNodemailerConfig,
): SMTPPool.Options {
  const secure = config.secure ?? config.port === SECURE_PORT;
  const transportOptions: SMTPPool.Options = {
    pool: true,
    maxRequeues: config.maxRequeues ?? DEFAULT_MAX_REQUEUES,
    ...transportTimeouts(config),
    host: config.host,
    port: config.port,
    secure,
    requireTLS: config.requireTLS ?? (Boolean(config.auth) && !secure),
  };
  if (config.auth) {
    transportOptions.auth = config.auth;
  }
  return transportOptions;
}
