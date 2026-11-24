// Vendored from t3code fbcb3f2beb — packages/contracts/src/usageLimitSourceId.ts
// (MIT) https://github.com/pingdotgg/t3code — do not edit; run vendor/t3code/sync.ts

import * as Schema from "effect/Schema";

// Separate module avoids an import cycle between settings and usage-limit contracts.
export const UsageLimitSourceId = Schema.String.pipe(Schema.brand("UsageLimitSourceId"));
export type UsageLimitSourceId = typeof UsageLimitSourceId.Type;
