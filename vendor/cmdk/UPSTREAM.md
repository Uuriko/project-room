# Upstream provenance

Source reference: [cmdk `dd2250ed608443e8f32bafc5fa2d1d07a3746aa3`](https://github.com/dip/cmdk/tree/dd2250ed608443e8f32bafc5fa2d1d07a3746aa3). The MIT license from this pin matches the license in the published package.

Room uses the [published npm package `cmdk@1.1.1`](https://www.npmjs.com/package/cmdk/v/1.1.1), unmodified, with registry SHA-512 integrity `Vsv7kFaXm+ptHDMZ7izaRsP70GgrW9NBNGswt9OZaVBLlE0SNpDq8eu/VGXyF9r7M0azK3Wy7OlYXsuyYLFzHg==`. The published metadata does not name a Git commit. The source pin records the implementation and API reviewed. `package-lock.json` pins the package and its complete installed dependency closure.

`command.ts` is a local re-export. The isolated workbench uses cmdk's inline command root, input, list, groups and items within its own native dialog. Room owns the supplied entries, permission checks, exact target selection, opener and caret restoration, and route behavior. The authenticated request preview also uses those primitives for an inline changed-file picker. It passes only paths from the selected, verified result and restores focus to the selected file or the picker opener.

With the inline component deferred, the client build places cmdk and the reachable Radix code in deferred command chunks. The authenticated preview loads the changed-file picker only when opened. The package lock lists MIT dependencies and `tslib@2.9.1` under 0BSD. Source maps show `tslib` in the lazy chunk. React and ReactDOM use the workbench's existing 19.3.0 copies through its build aliases. The deferred chunk contains no second React runtime.
