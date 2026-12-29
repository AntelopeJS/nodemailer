<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · NODEMAILER: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/nodemailer`

<a href="https://www.npmjs.com/package/@antelopejs/nodemailer"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/nodemailer?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/nodemailer?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/interface-email/tree/main/docs"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The AntelopeJS email module. It sends the email interface's messages over SMTP with Nodemailer.**

[Documentation](https://github.com/AntelopeJS/interface-email/tree/main/docs) · [Interfaces](#interfaces) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

The AntelopeJS Nodemailer module sends the email interface's messages over SMTP with [Nodemailer](https://nodemailer.com).

## Interfaces

| Interface                                                                      | Documentation                                                         |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| [`@antelopejs/interface-email`](https://github.com/AntelopeJS/interface-email) | [Email](https://github.com/AntelopeJS/interface-email/tree/main/docs) |

The module implements `Send`, `SendBatch`, `SendTemplate`, and `GetCapabilities`. It supports inline templates, attachments, `replyTo`, and priorities. It does not support provider-hosted templates, so `SendTemplate` with a template ID returns a `NOT_SUPPORTED` error.

With `recipientVariables`, `SendTemplate` sends each `to` recipient a message of their own, with their variables over the shared ones. Each key must be the address of a `to` recipient, written the same way. With several recipients, the send fails when `cc` or `bcc` is set, because each copy address would get every message. The one response covers all the messages, so it has no `messageId`. When only some messages fail, the error code is `PARTIAL_FAILURE` and the error message names each failed recipient.

An attachment given by `url` is downloaded before the message is sent, and held in memory. The URL is an `http:`, `https:` or `data:` one. The send fails when the host answers with a redirect, when its HTTPS certificate is not valid, when the file is larger than 64 MiB, or when the download takes more than 2 minutes. For a link that redirects, pass the URL it leads to. An attachment with no `content`, `path` or `url` fails the send.

Each text of a message, such as `subject`, `html` or an attachment's `filename`, must be a string, and an attachment's `content` a string or a `Buffer`. Any other value fails the send, and the error names the field.

## Install

```bash
ajs project modules add @antelopejs/nodemailer
```

The module ships no default configuration. Add a `config` block before you start the project.

## Configuration

```typescript [antelope.config.ts]
import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "my-project",
  modules: {
    nodemailer: {
      source: {
        type: "package",
        package: "@antelopejs/nodemailer",
        version: "~0.2.0",
      },
      config: {
        host: "smtp.example.com",
        port: 587,
        secure: false,
        auth: { user: "smtp-user", pass: "smtp-password" },
        defaults: { from: "noreply@example.com" },
      },
    },
  },
  envOverrides: {
    SMTP_PASSWORD: "modules.nodemailer.config.auth.pass",
  },
});
```

| Key                 | Description                                                                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`              | SMTP host. Required unless `ethereal` is `true`.                                                                                                                                                                 |
| `port`              | SMTP port, an integer from 1 to 65535. Required unless `ethereal` is `true`.                                                                                                                                     |
| `secure`            | Use TLS from the start of the connection. Defaults to `true` on port 465 and `false` otherwise.                                                                                                                  |
| `requireTLS`        | Require STARTTLS. Defaults to `true` when `auth` holds credentials and `secure` resolves to `false`. Set to `false` to allow clear-text authentication.                                                          |
| `maxRequeues`       | Times a message is requeued after its SMTP connection closes mid-send, before the send fails. A non-negative integer, `3` by default.                                                                            |
| `connectionTimeout` | Milliseconds the connection to the SMTP server may take to open and be greeted, before the send fails. A positive integer, `10000` by default.                                                                   |
| `greetingTimeout`   | Milliseconds to wait for the server's greeting once the connection is open, within what is left of `connectionTimeout`, before the send fails. A positive integer, `10000` by default.                           |
| `socketTimeout`     | Milliseconds the server may stay silent during a send before it fails. An idle pooled connection is closed after the same time, or after 4 minutes when that is shorter. A positive integer, `30000` by default. |
| `auth`              | Optional SMTP credentials, `{ user, pass }`. Both must be non-empty when set. `null`, `false`, `0` and `""` mean no credentials.                                                                                 |
| `defaults.from`     | Sender used when a message has no `from`. A message whose sender holds no address fails.                                                                                                                         |
| `ethereal`          | Set to `true` in development to send through a temporary [Ethereal](https://ethereal.email) account instead.                                                                                                     |

Each message the SMTP server takes logs one line with its Message-ID, how long the server took and the server's answer, where a relay gives its queue id: `[Email] <id@example.com> accepted by the SMTP server in 412 ms: 250 2.0.0 OK: queued as …`. The line names no recipient of its own. When the server takes a message but refuses some of its recipients, `Send` reports a success, and the module logs a warning with the number of refused recipients and the server's reasons.

A server that does not answer within the three timeouts fails the send, which `Send` reports as a `SEND_FAILED` response.

With `ethereal: true`, the module ignores the other keys, creates an account at startup, logs its address and uses it as the default sender. Each sent message logs a preview URL where you can read it. If the Ethereal account API fails or gives no answer within 10 seconds, the module logs one warning and starts without a transporter, and each send returns a failure.

## Quick start

In the module that sends email, add the interface:

```bash
pnpm add @antelopejs/interface-email
```

```typescript
import { Send } from "@antelopejs/interface-email";

const result = await Send({
  to: "user@example.com",
  subject: "Welcome",
  text: "Your account is ready.",
  html: "<p>Your account is ready.</p>",
});
```

`result.success` tells you whether the SMTP server accepted the message. On a failure, `result.error` holds the error code and message, and `result.error.retryable` tells you whether the same message can succeed later. It is `false` when the server refused the message for good, with a 5xx reply other than 503, and when the message itself is not valid.

It is also `false` when the connection failed after the whole message went out. The server may have accepted that message, so `result.status` is `unknown` and a retry could deliver it twice.

## Documentation

- [Email](https://github.com/AntelopeJS/interface-email/tree/main/docs): the `@antelopejs/interface-email` contract this module implements.
- [Configuration](https://framework.antelopejs.com/docs/concepts/configuration): module sources, `config` blocks, and config variables in `antelope.config.ts`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                       | Supported | Tested with |
| ----------------------------- | --------- | ----------- |
| `@antelopejs/interface-core`  | `~0.5.1`  | `0.5.7`     |
| `@antelopejs/interface-email` | `~0.2.2`  | `0.2.4`     |

<!-- antelopejs-docs-compat:end -->

## Contributing

Use the Node.js version in `.nvmrc` and the pnpm version in the `packageManager` field of `package.json`:

```bash
pnpm install
pnpm dev            # run the playground/ project with an Ethereal account
pnpm lint
pnpm format:check
pnpm knip
pnpm test           # build, then ajs module test
```

Read the [contribution guidelines](https://github.com/AntelopeJS/.github/blob/main/CONTRIBUTING.md) before opening a pull request.

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | [`api`](https://github.com/AntelopeJS/api)                                                                                                                                                                                                          |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · [`rethinkdb`](https://github.com/AntelopeJS/rethinkdb)                                 |
| Event store  | [`interface-event-store`](https://github.com/AntelopeJS/interface-event-store)                                                                                                                                                                                                                                                                                                                                             | [`event-store-database`](https://github.com/AntelopeJS/event-store-database) · [`clickhouse`](https://github.com/AntelopeJS/clickhouse)                                                                                                             |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | **`nodemailer`** · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                                                                   |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

[Apache-2.0](LICENSE)

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->
