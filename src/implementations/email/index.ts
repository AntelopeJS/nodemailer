import type {
  BatchEmailParams,
  BatchEmailResponse,
  EmailParams,
  EmailResponse,
  ProviderCapabilities,
  ProviderFeatures,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import { type NodemailerConfig, validateConfig } from "./config";
import {
  buildMailOptions,
  getFirstRecipient,
  overrideDefaults,
} from "./mail-options";
import {
  createBatchMessageResponse,
  createFailureResponse,
  createInitialBatchState,
  createNotSupportedResponse,
  createPersonalizedResponse,
  createSuccessResponse,
  getMessageId,
  logAcceptance,
  logPreviewUrl,
  logRefusedRecipients,
  PROVIDER_NAME,
  updateBatchState,
} from "./responses";
import { isProviderTemplate, renderMessages } from "./template";
import {
  type BodyListener,
  getTransporter,
  initializeEtherealTransporter,
  initializeStandardTransporter,
} from "./transporter";

export async function initTransporter(config: NodemailerConfig): Promise<void> {
  const parsedConfig = validateConfig(config);
  if (parsedConfig.ethereal === true) {
    await initializeEtherealTransporter();
    return;
  }
  initializeStandardTransporter(parsedConfig);
}

const UNDESCRIBABLE_ERROR_MESSAGE =
  "sendMail failed with a value that has no string form";

export async function Send(params: EmailParams): Promise<EmailResponse> {
  let isBodySent = false;
  const listener: BodyListener = {
    onBodySent: () => {
      isBodySent = true;
    },
  };
  try {
    const transporter = getTransporter();
    const mailOptions = { ...(await buildMailOptions(params)), ...listener };
    const startedAt = Date.now();
    const info = await transporter.sendMail(mailOptions);
    logAcceptance(info, Date.now() - startedAt);
    logRefusedRecipients(info);
    logPreviewUrl(info);
    return createSuccessResponse(getMessageId(info));
  } catch (error) {
    try {
      return createFailureResponse(
        error instanceof Error ? error : new Error(String(error)),
        isBodySent,
      );
    } catch {
      return createFailureResponse(
        new Error(UNDESCRIBABLE_ERROR_MESSAGE),
        isBodySent,
      );
    }
  }
}

export async function SendBatch(
  params: BatchEmailParams,
): Promise<BatchEmailResponse> {
  const continueOnError = params.continueOnError ?? true;
  const state = createInitialBatchState();

  for (const [index, message] of params.messages.entries()) {
    const mergedParams = overrideDefaults(params.defaults, message);
    const result = await Send(mergedParams);
    const recipient = getFirstRecipient(mergedParams.to);

    state.responses.push(
      createBatchMessageResponse(result, message, index, recipient),
    );
    updateBatchState(state, result);

    if (!result.success && !continueOnError) {
      break;
    }
  }

  return {
    success: state.failed === 0,
    total: params.messages.length,
    successful: state.successful,
    failed: state.failed,
    responses: state.responses,
  };
}

export async function SendTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  if (isProviderTemplate(params.template)) {
    return createNotSupportedResponse();
  }

  let messages: EmailParams[];
  try {
    messages = renderMessages(params, params.template);
  } catch (error) {
    return createFailureResponse(
      error instanceof Error ? error : new Error(String(error)),
      false,
    );
  }

  const [only, ...others] = messages;
  if (only && others.length === 0) {
    return Send(only);
  }
  return createPersonalizedResponse(await SendBatch({ messages }));
}

function getProviderFeatures(): ProviderFeatures {
  return {
    batch: true,
    templates: true,
    providerTemplates: false,
    scheduling: false,
    openTracking: false,
    clickTracking: false,
    inlineAttachments: true,
    tags: false,
    metadata: false,
    priority: true,
  };
}

export function GetCapabilities(): Promise<ProviderCapabilities> {
  return Promise.resolve({
    name: PROVIDER_NAME,
    features: getProviderFeatures(),
  });
}
