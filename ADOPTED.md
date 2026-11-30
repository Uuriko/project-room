# Adopted projects

| Donor | Pin and files | License and notices | Strategy and owner |
|---|---|---|---|
| [T3 Code](https://github.com/pingdotgg/t3code) | [Room fork at bf0a0ce](https://github.com/Uuriko/t3code/tree/bf0a0cebdae9fece2f496e8b371df216a5dfbb3e), entire tree at vendor/t3code | MIT. Retain upstream LICENSE and third-party notices in redistributed source and binaries. Room uses Apache-2.0 with a separately scoped MIT license for Agent Room. Keep donor attribution and use Room branding before distributing a client. | Track upstream providers and clients through explicit submodule updates. Room-owned integration belongs outside the fork. Owner Codex. |

Initialize the pinned fork with `git submodule update --init --depth 1 vendor/t3code`. Do not publish private Room data into the fork.
