export { NodeId, ProviderSessionId, RuntimeRequestId, ThreadId } from "./baseSchemas.ts";
export { ProviderApprovalDecision, ProviderApprovalOption, ProviderUserInputAnswers } from "./providerPolicy.ts";

import type { ProviderSessionId, RuntimeRequestId } from "./baseSchemas.ts";

export interface RuntimeRequestProjection {
  readonly id: RuntimeRequestId;
  readonly status: string;
  readonly responseCapability: { readonly type: "live"; readonly providerSessionId: ProviderSessionId }
    | { readonly type: "unavailable" };
}

export interface OrchestrationV2ThreadProjection {
  readonly runtimeRequests: ReadonlyArray<RuntimeRequestProjection>;
}
