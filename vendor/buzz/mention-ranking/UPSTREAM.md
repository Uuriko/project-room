# Upstream provenance

Source [Block Buzz App](https://github.com/block/buzz-app/tree/352f46e77e4eb0682fe2c29b7139f823f2effc74/src/features/search), pin `352f46e77e4eb0682fe2c29b7139f823f2effc74`. The upstream Apache License 2.0 is included.

Imported `src/features/search/person-match.ts` and `src/features/search/person-match.test.ts` byte for byte. Buzz uses this matcher in mentions, recipient selection, and member search. The matcher has no runtime dependencies. The upstream tests use Vitest.

Room uses the match tiers to find named agents and hosts in the roster supplied to its picker. Room assigns and validates seats independently. The vendored matcher never resolves identities, grants access, or sends an assignment.
