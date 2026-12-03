# Preview viewport controls

Source: [Vibestack Studio's viewport control and mobile preview wrapper](https://github.com/lalalune/vibestack/blob/2d2d21ba431ec35a16a1ca746d8bdba85d3cea11/packages/studio/src/page/Components.tsx#L770-L801). Pinned revision: `2d2d21ba431ec35a16a1ca746d8bdba85d3cea11`. MIT license included here.

Room adapts the two mutually exclusive viewport buttons, their pressed states and the centered 24-rem mobile width into the existing native Workspace dialog in `src/workspace-previews-ui.js` and `src/styles.css`. The protected frame, point selection and exact-version handoff are Room code. No Studio runtime or component package is required.
