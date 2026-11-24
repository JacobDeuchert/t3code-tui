// Vendored from t3code fbcb3f2beb — packages/contracts/src/orchestrationDispatch.ts
// (MIT) https://github.com/pingdotgg/t3code — do not edit; run vendor/t3code/sync.ts

import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.js";

export class OrchestrationDispatchCommandError extends Schema.TaggedError<OrchestrationDispatchCommandError>()(
  "OrchestrationDispatchCommandError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
    bootstrapThreadDisposition: Schema.optional(Schema.Literals(["deleted", "not-created"])),
  },
) {}
