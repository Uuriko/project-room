# Upstream provenance

Source [T3 Code](https://github.com/pingdotgg/t3code/tree/a7256d68238adb00583cd51fa66256d1f1b6e944/packages/effect-codex-app-server), commit `a7256d68238adb00583cd51fa66256d1f1b6e944`. The repo's MIT license is included here.

Imported byte-for-byte from `packages/effect-codex-app-server`: every file under `src/` and `test/`, including generated protocol sources and five upstream test files. Left upstream generator and monorepo TypeScript config in the donor checkout. Adapted only the package manifest to use explicit versions and an independent test command inside Project Room. The generated schemas must be refreshed using the donor generator at the chosen pin.

Catalog rows `t3-provider-codex`, `t3-contracts` and `t3-runtime-approval`. This is the transport dependency of the larger adapter and approval cohort.

Approval companion from the same pin:

- `approval/RuntimeRequestService.ts` and `approval/RuntimeRequestService.test.ts` are byte-identical copies from `apps/server/src/orchestration-v2/`.
- `approval/contracts/{baseSchemas,providerPolicy,chatAttachment}.ts` are byte-identical copies from `packages/contracts/src/`.
- Local `approval/ProjectionStore.ts`, `approval/ProviderSessionManager.ts` and `approval/contracts/index.ts` provide type and service seams for the unchanged upstream test. They have no live layers or Room operations. `vitest.config.ts` maps those interfaces for local tests. The source's broader orchestration, UI and concrete Codex adapter are outside this import tranche.

Web component smoke fixture: `approval/web/chat/ComposerPendingApprovalActions.tsx` is byte-identical to `apps/web/src/components/chat/ComposerPendingApprovalActions.tsx`. Local UI and translation shims only exercise the donor control's independent rendering. The local test is separate from the upstream suite. Room product routing, interactive accessibility and the surrounding T3 timeline are not implemented by this import.
