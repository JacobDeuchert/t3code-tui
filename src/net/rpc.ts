import { PreviewEvent, PreviewListInput, PreviewListResult } from "../../vendor/t3code/contracts/preview.js";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import { EnvironmentAuthorizationError } from "../../vendor/t3code/contracts/auth.js";
import { ForwardCompatibleArray } from "../../vendor/t3code/contracts/baseSchemas.js";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "../../vendor/t3code/contracts/chatAttachment.js";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadLaunchError,
} from "../../vendor/t3code/contracts/orchestrationV2.js";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
} from "../../vendor/t3code/contracts/secretRequest.js";
import {
  Project,
  ProjectMutation,
  ProjectMutationError,
} from "../../vendor/t3code/contracts/project.js";

/** Loose subset of upstream's ProviderOptionDescriptor; unknown shapes are dropped, not fatal. */
export const TuiOptionDescriptor = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  options: Schema.optionalKey(
    ForwardCompatibleArray(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        isDefault: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  currentValue: Schema.optionalKey(Schema.Unknown),
  /** Choices applied by rewriting the prompt (Claude "ultrathink"), not via options. */
  promptInjectedValues: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type TuiOptionDescriptor = typeof TuiOptionDescriptor.Type;

export const TuiProviderModel = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  isDefault: Schema.optionalKey(Schema.Boolean),
  capabilities: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        optionDescriptors: Schema.optionalKey(ForwardCompatibleArray(TuiOptionDescriptor)),
      }),
    ),
  ),
});

export const TuiProvider = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  models: ForwardCompatibleArray(TuiProviderModel),
  availability: Schema.optionalKey(Schema.String),
  /** The provider can't change models once a conversation has started. */
  requiresNewThreadForModelChange: Schema.optionalKey(Schema.Boolean),
});

/** Loose subset of upstream's ServerProviderSkill. */
export const TuiProviderSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  shortDescription: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean,
  /** Claude `user-invocable: false`: only agents invoke it, so composers hide it. */
  userInvocable: Schema.optionalKey(Schema.Boolean),
});
export type TuiProviderSkill = typeof TuiProviderSkill.Type;

/** A provider's skills, machine-wide and per scanned workspace (`server.refreshProviders`). */
export const TuiProviderSkills = Schema.Struct({
  instanceId: Schema.String,
  skills: Schema.optionalKey(ForwardCompatibleArray(TuiProviderSkill)),
  workspaceSnapshots: Schema.optionalKey(
    ForwardCompatibleArray(
      Schema.Struct({
        cwd: Schema.String,
        skills: ForwardCompatibleArray(TuiProviderSkill),
        slashCommandsPending: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
});
export type TuiProviderSkills = typeof TuiProviderSkills.Type;

export const TuiServerConfig = Schema.Struct({
  environment: Schema.optionalKey(
    Schema.Struct({
      capabilities: Schema.optionalKey(
        Schema.Struct({
          /** Server picks steer/queue/restart for message.dispatch (deliveryIntent). */
          serverResolvedCommandContext: Schema.optionalKey(Schema.Boolean),
          /** Accepts `thread.fork` with `sideChat: true` (hidden side chats). */
          sideChats: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    }),
  ),
  providers: ForwardCompatibleArray(TuiProvider),
  settings: Schema.optionalKey(
    Schema.Struct({
      /** Settings → Threads → Suggest next prompt; missing on servers without the feature. */
      promptSuggestionsEnabled: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type TuiServerConfig = typeof TuiServerConfig.Type;

const LooseServerConfigError = Schema.Struct({
  _tag: Schema.String,
  message: Schema.String,
});

export const TuiRpcGroup = RpcGroup.make(
  Rpc.make("preview.list", {
    payload: PreviewListInput,
    success: PreviewListResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make("subscribePreviewEvents", {
    payload: Schema.Struct({}),
    success: PreviewEvent,
    error: EnvironmentAuthorizationError,
    stream: true,
  }),
  Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
    payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
    success: OrchestrationV2RpcSchemas.dispatchCommand.output,
    error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
    payload: OrchestrationV2RpcSchemas.launchThread.input,
    success: OrchestrationV2RpcSchemas.launchThread.output,
    error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
    payload: OrchestrationV2RpcSchemas.subscribeShell.input,
    success: OrchestrationV2RpcSchemas.subscribeShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
    payload: OrchestrationV2RpcSchemas.subscribeThread.input,
    success: OrchestrationV2RpcSchemas.subscribeThread.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  }),
  Rpc.make("projects.mutate", {
    payload: ProjectMutation,
    success: Project,
    error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
  }),
  Rpc.make("assets.persistChatAttachments", {
    payload: PersistChatAttachmentsInput,
    success: PersistChatAttachmentsResult,
    error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
  }),
  Rpc.make("secrets.answerRequest", {
    payload: SecretRequestAnswerInput,
    error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
  }),
  Rpc.make("server.refreshProviders", {
    payload: Schema.Struct({
      instanceId: Schema.String,
      cwd: Schema.String,
      /** Reply with only the requested instance's cwd snapshot, not every scanned workspace. */
      workspaceSnapshotsOnDemand: Schema.Boolean,
    }),
    success: Schema.Struct({ providers: ForwardCompatibleArray(TuiProviderSkills) }),
    error: Schema.Union([EnvironmentAuthorizationError, LooseServerConfigError]),
  }),
  Rpc.make("server.getConfig", {
    payload: Schema.Struct({}),
    success: TuiServerConfig,
    error: Schema.Union([EnvironmentAuthorizationError, LooseServerConfigError]),
  }),
);
