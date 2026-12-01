import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { ProviderApprovalDecision, ProviderSessionId, ProviderUserInputAnswers, RuntimeRequestId } from "./contracts/index.ts";

export interface ProviderAdapterV2RuntimeRequestResponseInput {
  readonly requestId: RuntimeRequestId;
  readonly decision?: ProviderApprovalDecision;
  readonly feedback?: string;
  readonly answers?: ProviderUserInputAnswers;
}

export class ProviderSessionManagerV2 extends Context.Service<ProviderSessionManagerV2, {
  readonly get: (sessionId: ProviderSessionId) => Effect.Effect<Option.Option<{
    readonly respondToRuntimeRequest: (input: ProviderAdapterV2RuntimeRequestResponseInput) => Effect.Effect<void, unknown>;
  }>, unknown>;
}>()("t3/orchestration-v2/ProviderSessionManager/ProviderSessionManagerV2") {}
