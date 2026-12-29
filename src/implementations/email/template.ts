import {
  type EmailParams,
  type InlineTemplate,
  type JsonObject,
  type ProviderTemplate,
  renderInlineTemplate,
  type TemplateEmailParams,
} from "@antelopejs/interface-email";

import {
  getFirstRecipient,
  isText,
  overrideDefaults,
  UnsendableError,
} from "./mail-options";

export function isProviderTemplate(
  template: ProviderTemplate | InlineTemplate,
): template is ProviderTemplate {
  return "id" in template && template.id !== undefined;
}

function toList<Item>(items: Item | Item[] | undefined): Item[] {
  if (items === undefined) {
    return [];
  }
  return Array.isArray(items) ? items : [items];
}

/** One message per `to` recipient, each with its own variables, when `recipientVariables` holds any. Otherwise one message for all of them. */
function personalize(params: TemplateEmailParams): TemplateEmailParams[] {
  const personal = new Map<string, JsonObject>(
    Object.entries(params.recipientVariables ?? {}),
  );
  if (personal.size === 0) {
    return [params];
  }

  const recipients = toList(params.to);
  const emails = new Set(recipients.map(getFirstRecipient));
  const stranger = [...personal.keys()].find((email) => !emails.has(email));
  if (stranger !== undefined) {
    throw new UnsendableError(
      `recipientVariables names "${stranger}", which is not in "to"`,
    );
  }
  const copies = [...toList(params.cc), ...toList(params.bcc)];
  if (recipients.length > 1 && copies.length > 0) {
    throw new UnsendableError(
      "recipientVariables sends one message per recipient, so each cc and bcc address would get every one of them",
    );
  }

  return recipients.map((to) => ({
    ...params,
    to,
    variables: overrideDefaults<JsonObject>(
      params.variables,
      personal.get(getFirstRecipient(to)) ?? {},
    ),
  }));
}

export function renderMessages(
  params: TemplateEmailParams,
  template: InlineTemplate,
): EmailParams[] {
  const { content } = template;
  if (!isText(content)) {
    throw new UnsendableError("template.content must be a string");
  }
  return personalize(params).map((message) => {
    const rendered = renderInlineTemplate(content, message.variables ?? {});
    return {
      ...message,
      subject: message.subject ?? "",
      ...(template.type === "html" ? { html: rendered } : { text: rendered }),
    };
  });
}
