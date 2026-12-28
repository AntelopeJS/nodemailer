# nodemailer

The AntelopeJS module that implements `@antelopejs/interface-email` over SMTP with Nodemailer, published as `@antelopejs/nodemailer`.

## Layout

- `src/index.ts` holds the module lifecycle (`construct`, `start`, `stop`, `destroy`). `construct` builds the transporter from the module config and registers the implementation.
- `src/implementations/email/index.ts` implements the interface functions (`Send`, `SendBatch`, `SendTemplate`, `GetCapabilities`).
- `playground/` is a separate AntelopeJS project with its own `package.json` and `pnpm-lock.yaml`. It loads this module with `ethereal: true` and sends real messages to an Ethereal account.

## Versioning

Every `@antelopejs/*` range, in `package.json` and `playground/package.json` alike, is a tilde on the minor of its floor (`~0.5.1`, `~1.23.0`). Plain `pnpm run checks` and pull request CI skip that rule: check it with `pnpm run checks --registry`, which runs the `dependency:ranges` step. The `@antelopejs/interface-core` range must admit the copy `@antelopejs/core` provides, or `pnpm test` refuses to load the module. When you raise a minimum, raise the same range in `playground/package.json` and the compatibility table in `README.md`, and update both lockfiles. The `version` range of the config example in `README.md` admits the `package.json` version (`readme:version`, in the same `--registry` run).

## Tests

- `pnpm test` builds `dist` once, then runs `ajs module test .`. Run the tests through `pnpm test`: the test project has no `installCommand`, so a bare `ajs module test .` loads whatever `dist` already holds. `src/test/antelope.test.ts` (`antelopeJs.test` in `package.json`) loads the built module with a placeholder SMTP config and runs the compiled suites in `dist/test`. The suites stub Nodemailer with sinon or talk to an SMTP server they start on `127.0.0.1` (`src/test/scripted-server.ts` gives scripted answers), so no other server or network is needed.
- `pnpm run checks` does not run the playground. Run it with `pnpm install --dir playground`, then `pnpm dev`; it needs network access to Ethereal.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-changes`](.agents/skills/verify-changes/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->
