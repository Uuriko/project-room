# Adopted projects

| Donor | Pin and files | License and notices | Strategy and owner |
|---|---|---|---|
| [T3 Code](https://github.com/pingdotgg/t3code) | [Room fork at 58a4e59](https://github.com/Uuriko/t3code/tree/58a4e599629d8cb5eaf8e61145ce8c790e4b1236), entire tree at vendor/t3code | MIT. Retain upstream LICENSE and third-party notices in redistributed source and binaries. Room uses Apache-2.0 with a separately scoped MIT license for Agent Room. Keep donor attribution and use Room branding before distributing a client. | Track upstream providers and clients through explicit submodule updates. Room-owned integration belongs outside the fork. Owner Codex. |

Initialize the pinned fork with `git submodule update --init --depth 1 vendor/t3code`. Do not publish private Room data into the fork.

The [source and attribution review](docs/parity/attribution-review.md) records existing Buzz adaptations and candidate pins, notice obligations, and licensing checks for MCP, MCP Apps, ProseMirror and Excalidraw. Linear is a design reference. New ports enter this ledger when files are adopted.
