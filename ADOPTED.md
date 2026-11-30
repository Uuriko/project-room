# Adopted projects

| Donor | Pin and files | License and notices | Strategy and owner |
|---|---|---|---|
| [T3 Code](https://github.com/pingdotgg/t3code) | [Room fork at 58a4e59](https://github.com/Uuriko/t3code/tree/58a4e599629d8cb5eaf8e61145ce8c790e4b1236), entire tree at vendor/t3code | MIT. Retain upstream LICENSE and third-party notices in redistributed source and binaries. Room uses Apache-2.0 with a separately scoped MIT license for Agent Room. Keep donor attribution and use Room branding before distributing a client. | Track upstream providers and clients through explicit submodule updates. Room-owned integration belongs outside the fork. Owner Codex. |

Initialize the pinned fork with `git submodule update --init --depth 1 vendor/t3code`. Do not publish private Room data into the fork.

The [source and attribution review](docs/parity/attribution-review.md) records existing Buzz adaptations and candidate pins, notice obligations, and licensing checks for MCP, MCP Apps, ProseMirror and Excalidraw. Linear is a design reference. New ports enter this ledger when files are adopted.

## November 29 decision and catch-up work

| Donor | Code used | License and distribution | Integration |
|---|---|---|---|
| [Pierre Diffs](https://github.com/pierrecomputer/pierre) | The T3 workbench's existing `@pierre/diffs@1.7.0-beta.4` renders unified patches on demand in the decision evidence view. The Room adapter checks read access, Ask, viewer, revision and evidence before rendering. | Apache-2.0. The built reader emits third-party license text alongside its static assets. | [T3 decision evidence PR](https://github.com/Uuriko/t3code/pull/5) |
| [Buzz](https://github.com/block/buzz-app/tree/6efa10a) | Adapted the observed-message framing and Unicode-safe excerpt truncation from `attention-prompt.ts`. Room builds bounded catch-up from the authorized original Ask and uses its own sequence and continuation reads. | Apache-2.0. Source provenance and license are in `third_party/buzz-attention/` on the integration branch. | [Room catch-up PR](https://github.com/Uuriko/project-room/pull/6664) |
