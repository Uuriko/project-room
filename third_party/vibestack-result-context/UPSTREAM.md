# Upstream provenance

[Vibestack](https://github.com/lalalune/vibestack), commit `2d2d21ba431ec35a16a1ca746d8bdba85d3cea11`, MIT. The [source diff renderer](https://github.com/lalalune/vibestack/blob/2d2d21ba431ec35a16a1ca746d8bdba85d3cea11/packages/studio/src/page/Build.tsx#L92-L98) selects every changed row, three surrounding rows, and one omission marker per skipped run.

`src/result-comparison.js` adapts that selection to Room’s existing exact-version line operations and escaped HTML. The omission marker reports how many unchanged lines it represents. The Room reader supplies the versions, authorization, diff size limit, withdrawal handling, and earlier-result link. The donor JSX and diff engine are outside this adaptation.
