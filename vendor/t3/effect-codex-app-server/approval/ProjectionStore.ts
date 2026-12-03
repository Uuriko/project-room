import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { RuntimeRequestId, RuntimeRequestProjection, ThreadId } from "./contracts/index.ts";

export class ProjectionStoreV2 extends Context.Service<ProjectionStoreV2, {
  readonly getRuntimeRequest: (
    threadId: ThreadId, requestId: RuntimeRequestId,
  ) => Effect.Effect<RuntimeRequestProjection | undefined, unknown>;
}>()("t3/orchestration-v2/ProjectionStore/ProjectionStoreV2") {}
