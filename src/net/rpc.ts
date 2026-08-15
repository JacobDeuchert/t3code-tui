import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import { EnvironmentAuthorizationError } from "../../vendor/t3code/contracts/auth.js";
import { ForwardCompatibleArray } from "../../vendor/t3code/contracts/baseSchemas.js";
import {
  ClientOrchestrationCommand,
  DispatchResult,
  OrchestrationDispatchCommandError,
  OrchestrationGetSnapshotError,
  OrchestrationShellStreamItem,
  OrchestrationSubscribeShellInput,
  OrchestrationSubscribeThreadInput,
  OrchestrationThreadStreamItem,
} from "../../vendor/t3code/contracts/orchestration.js";

export const TuiProviderModel = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  isDefault: Schema.optionalKey(Schema.Boolean),
});

export const TuiProvider = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  models: ForwardCompatibleArray(TuiProviderModel),
  availability: Schema.optionalKey(Schema.String),
});

export const TuiServerConfig = Schema.Struct({
  providers: ForwardCompatibleArray(TuiProvider),
});
export type TuiServerConfig = typeof TuiServerConfig.Type;

const LooseServerConfigError = Schema.Struct({
  _tag: Schema.String,
  message: Schema.String,
});

export const TuiRpcGroup = RpcGroup.make(
  Rpc.make("orchestration.dispatchCommand", {
    payload: ClientOrchestrationCommand,
    success: DispatchResult,
    error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
  }),
  Rpc.make("orchestration.subscribeShell", {
    payload: OrchestrationSubscribeShellInput,
    success: OrchestrationShellStreamItem,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make("orchestration.subscribeThread", {
    payload: OrchestrationSubscribeThreadInput,
    success: OrchestrationThreadStreamItem,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make("server.getConfig", {
    payload: Schema.Struct({}),
    success: TuiServerConfig,
    error: Schema.Union([EnvironmentAuthorizationError, LooseServerConfigError]),
  }),
);
