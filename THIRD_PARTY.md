# Attribution and license scope

Original Project Room code and documentation are licensed under Apache-2.0.
Existing third-party notices remain effective. The root license does not
relicense dependencies, quoted source material or third-party artwork.

- **Rowboat:** scheduler/board and agent-card adaptations are identified in
  `scripts/room`, `ROOM-HEALTH.md`, and `lanes/instinct.md`. Preserve these
  notices and [NOTICE](NOTICE). Upstream:
  https://github.com/rowboatlabs/rowboat (Apache-2.0).
- **Buzz:** the hash-chained signal log (`server/signal-log.mjs`) adapts the
  version-2 TLV hash preimage and canonical JSON from
  [block/buzz](https://github.com/block/buzz) `crates/buzz-audit/src/hash.rs`
  at commit `fae3f03` (Apache-2.0, Copyright 2026 Block, Inc.). See [NOTICE](NOTICE).
  Local changes: own domain tag, u64 millisecond timestamps instead of RFC 3339 text,
  no legacy v1 encoding, Node `createHash`. The Apache-2.0 text is the root `LICENSE`.
  Other Buzz ideas (honest partial counts, never-go-dark states) are design influence, not code.
- **Research screenshots:** images in `research/**/screenshots/` depict other
  products for comparison. They are excluded from our Apache license; their
  associated research documents supply context and source links. Do not use
  them as Project Room product assets or imply endorsement.
- **Quotations, product names and logos:** third-party rights remain with their
  owners. Source links in research documents are attribution, not a license grant.
- **Test-audit skill:** `.agents/skills/test-audit/` is copied from [OpenClaw](https://github.com/openclaw/openclaw/blob/main/.agents/skills/test-audit/SKILL.md) (`SKILL.md` and `CAMPAIGN.md`). Copyright (c) 2026 OpenClaw Foundation, MIT. The MIT text is in `.agents/skills/test-audit/LICENSE`. The "Project Room" section at the end of `SKILL.md` is a local adaptation. This does not relicense the rest of the repository.
- **Anti-slop filter:** `.agents/skills/room-antislop/SKILL.md` adapts rules from [miqdadbadjuber/anti-slop](https://github.com/miqdadbadjuber/anti-slop) v3.2.20 (commit `388cbe3b6c37d5175b9f460015bb092ef9e34894`). Copyright (c) 2026 Miqdad Badjuber, MIT. The MIT text is in `.agents/skills/room-antislop/LICENSE`. The Room rules, precedence, and the list of upstream behaviors not adopted are local. This does not relicense the rest of the repository.
- **Inter:** `og/fonts/Inter-Regular.ttf` is Inter 4.1 Regular by The Inter Project Authors, used only to rasterize the runtime Open Graph glyph atlas. SIL Open Font License 1.1. The license text is `og/fonts/OFL.txt`. Upstream: https://github.com/rsms/inter
- **Dependencies:** Node.js and npm/pnpm dependencies retain their own licenses.
  Root and nested manifests/lockfiles identify exact packages. The Node service
  currently has no npm runtime dependencies; development and Workers build tools
  do. Redistributing a bundled runtime requires preserving its notices too.
- **herdr:** the session-adapter layer (`server/session-adapter.mjs`) and any vendored
  process-home code are derived from [herdrdev/herdr](https://github.com/herdrdev/herdr)
  (Apache-2.0), forked to https://github.com/Uuriko/herdr for version pinning and
  supply-chain stripping (remote manifest catalog disabled, telemetry/phone-home removed —
  see the fork's `DEMIGOD-CHANGES.md`). Copyright (c) herdrdev (as published upstream).
  Upstream NOTICE: none shipped; the Apache-2.0 LICENSE text is preserved in the fork.
  Local changes: enumerated in the fork's `DEMIGOD-CHANGES.md` (strip lane: `demigod/strip-v1`).

For a new dependency or imported asset, include its origin, version, license and
required notices in the same PR. Do not copy competitor code or assets without
permission merely because they can be viewed online. Report attribution mistakes
through a repository issue without republishing confidential material.

- **Buzz client metrics:** `client/operation-metrics.mjs` adapts the percentile,
  bounded-buffer and numeric request summary code from `block/buzz-app` revision
  `3fca4520a53dc5618c908361e332b84ff45dba6a`,
  `src/features/developer/client-metrics.ts` (Apache-2.0, Block, Inc.).
  See `third_party/buzz-metrics/NOTICE` and `LICENSE`. Room records only fixed
  operation labels and numbers; monitoring is disabled by default.

- T3 Code, Copyright (c) 2026 T3 Tools Inc., MIT. The vendor/t3code gitlink uses the Uuriko/t3code fork of pingdotgg/t3code at 58a4e599629d8cb5eaf8e61145ce8c790e4b1236. See [adoption history](ADOPTED.md) and the upstream LICENSE within the pinned tree.

- **cmdk:** The isolated Grouped Find fixture imports unmodified npm `cmdk@1.1.1` (Copyright (c) 2022 Paco Coursey, MIT). The reviewed source pin, package integrity, and complete dependency lock are in [vendor/cmdk](vendor/cmdk/UPSTREAM.md).

- **Buzz sidebar:** The replacement Room shell imports the Apache-2.0 sidebar frame, styles and layout primitives from the pinned [Buzz sidebar cohort](vendor/buzz/sidebar-frame/UPSTREAM.md), including its upstream notices.

- **Buzz composer:** The draft and send surface adopts the pinned Apache-2.0 [Buzz composer](vendor/buzz/composer/UPSTREAM.md). Room preserves its own draft storage and sends through its existing operation.
- **Buzz reading position:** The signed-in history uses the pinned Apache-2.0 [Buzz scroll correction and reading anchor](vendor/buzz/reading-position/UPSTREAM.md) around Room's authorized conversation pages.
