# Upstream provenance

Source [Block Buzz App](https://github.com/block/buzz-app/blob/352f46e77e4eb0682fe2c29b7139f823f2effc74/src/bundled/mentions/mention-query.ts), pin `352f46e77e4eb0682fe2c29b7139f823f2effc74`, Apache License 2.0. The upstream license is included.

Imported the textarea query parser and multiword admission helpers. The import points to Room’s existing byte-identical Buzz person matcher. The Nostr-only check for completed Buzz profile-link syntax is omitted because Room binds its seat identity separately from the draft text. The tests retain upstream boundary, UTF-16, and multiword cases without Buzz’s profile fixtures.
