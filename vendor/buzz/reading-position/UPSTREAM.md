# Upstream provenance

[Block Buzz App](https://github.com/block/buzz-app/tree/6e1a64dfb0896ff482a9942e1dc2456c2b6defd7/src/features/messages), commit `6e1a64dfb0896ff482a9942e1dc2456c2b6defd7`, Apache-2.0. License and upstream notice included.

| File | Upstream file | Adaptation |
| --- | --- | --- |
| `scroll-correction.ts` | `src/features/messages/scroll-correction.ts` | Unmodified. |
| `mac-webkit.ts` | `src/features/messages/mac-webkit.ts` | Unmodified. |
| `scroll-correction.test.ts` | `src/features/messages/scroll-correction.test.ts` | Unmodified. |
| `reply-tree.ts`, `reply-tree.test.ts` | `src/features/messages/reply-tree.ts` and its tests | Retains the branch grouping and missing-parent handling. Accepts a generic row with optional attachment metadata to avoid importing the Buzz relay. |
| `reading-anchor.ts` | `src/features/messages/ChannelTimeline.tsx` (`positionAt`) | Retains visible-paragraph preference and selected offset, and combines it with the correction helper. Room supplies the scroller, displayed rows, and fetch lifecycle. Anchor candidates use each message's own paragraph so an expanded thread can preserve an exact reply; rows within closed disclosures are excluded. |

The UI does not import the Buzz relay, virtualizer, or message/store authority. Room renders server-authorized pages and applies the position correction when a page changes.
