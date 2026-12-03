# Upstream provenance

Source [Block Buzz App](https://github.com/block/buzz-app/tree/352f46e77e4eb0682fe2c29b7139f823f2effc74/src/bundled/agent-activity), pin `352f46e77e4eb0682fe2c29b7139f823f2effc74`. The upstream Apache License 2.0 is included. Original copyright remains with the upstream contributors.

Imported `activity-presentation.ts` and `activity-presentation.test.ts` from `src/bundled/agent-activity`. The local source replaces its upstream `ToolItem` type dependency with the three-field `PresentationEntry` the formatter already consumes. The test helper now supplies that shape. All upstream assertions and the formatting behavior remain intact. No upstream runtime dependencies are required.

Room uses this formatter for presentation of already-authorized activity. This module makes no claims about execution, permission, or task state.
