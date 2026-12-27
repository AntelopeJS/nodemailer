import assert from "node:assert";

import { Logging } from "@antelopejs/interface-core/logging";
import type {
  BatchEmailMessage,
  EmailParams,
} from "@antelopejs/interface-email";
import sinon from "sinon";

import { Send, SendBatch } from "../implementations/email";
import {
  END_OF_BODY,
  HANG_UP,
  SILENCE,
  useScriptedServer,
} from "./scripted-server";

const MESSAGE: EmailParams = {
  from: "sender@example.com",
  to: "to@example.com",
  subject: "Delivery",
  text: "body",
};

/** Fields present with the value `undefined`, as a caller without strict types passes them. */
function unset(...fields: string[]): Record<string, undefined> {
  return Object.fromEntries(fields.map((field) => [field, undefined]));
}

describe("Retry advice of a failed send", () => {
  const server = useScriptedServer({ socketTimeout: 150 });

  const verdicts: [string, Record<string, string>, string, boolean][] = [
    ["a refused recipient", { "RCPT TO": "550 No user" }, "failed", false],
    ["a refused body", { [END_OF_BODY]: "554 Spam" }, "failed", false],
    ["a deferred recipient", { "RCPT TO": "451 Later" }, "failed", true],
    ["a deferred body", { [END_OF_BODY]: "451 Later" }, "failed", true],
    ["silence before the body", { "MAIL FROM": SILENCE }, "failed", true],
    ["silence after the body", { [END_OF_BODY]: SILENCE }, "unknown", false],
    ["a hang-up after the body", { [END_OF_BODY]: HANG_UP }, "unknown", false],
  ];
  for (const [label, answers, status, retryable] of verdicts) {
    it(`fails when ${label} is not reported as ${status}, retryable ${retryable}`, async () => {
      server().answers = answers;

      const response = await Send(MESSAGE);

      assert.deepEqual(
        [response.success, response.status, response.error?.retryable],
        [false, status, retryable],
      );
    });
  }

  it("fails when a message without a recipient is reported as retryable", async () => {
    const response = await Send({ ...MESSAGE, to: [] });

    assert.equal(response.success, false);
    assert.equal(response.error?.retryable, false);
  });
});

describe("Message that goes out", () => {
  const server = useScriptedServer();

  it("fails when recipients refused beside an accepted one leave no trace", async () => {
    const warn = sinon.stub(Logging, "Warn");
    server().answers = { "RCPT TO:<gone@": "550 5.1.1 No such user" };

    const response = await Send({
      ...MESSAGE,
      to: ["to@example.com", "gone@example.com"],
    }).finally(() => warn.restore());

    assert.equal(response.success, true);
    assert.equal(warn.callCount, 1);
    assert.match(
      String(warn.firstCall.args[0]),
      /^\[Email\] <\S+> was refused for 1 of 2 recipients: 550 5\.1\.1 No such user$/,
    );
  });

  it("fails when an option left undefined on a message erases its default", async () => {
    const message: BatchEmailMessage = { to: "to@example.com", subject: "S" };
    Object.assign(message, unset("from", "text"));

    await SendBatch({
      defaults: { from: "batch@example.com", text: "shared text" },
      messages: [message],
    });

    const body = server().deliveries[0]?.body ?? "";
    assert.match(body, /^From: batch@example\.com$/m);
    assert.match(body, /^shared text$/m);
  });

  const senders: [string, Pick<EmailParams, "from">][] = [
    ["no sender", {}],
    ["a name for a sender", { from: "Sender" }],
    ["an empty sender address", { from: { name: "Sender", email: "" } }],
  ];
  for (const [label, from] of senders) {
    it(`fails when a message with ${label} goes out`, async () => {
      const response = await Send({
        ...from,
        to: "to@example.com",
        replyTo: "reply@example.com",
        subject: "S",
        text: "body",
      });

      assert.match(response.error?.message ?? "", /has no sender/);
      assert.equal(server().deliveries.length, 0);
    });
  }
});
