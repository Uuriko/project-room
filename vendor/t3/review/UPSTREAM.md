# T3 diff review context

Pinned source: [T3 Code `a7256d68238adb00583cd51fa66256d1f1b6e944`](https://github.com/pingdotgg/t3code/tree/a7256d68238adb00583cd51fa66256d1f1b6e944), MIT. The upstream license is included.

- `reviewCommentContext.ts` is extracted from `apps/web/src/reviewCommentContext.ts`. Removed the application-specific Effect schema and pull-request metadata so this cohort has no dependency on T3's application contracts. Kept the selection, exact-side anchor, and context logic. Exported the existing row builder for the Room unified view. Included `isLineInFileDiff` from `apps/web/src/components/pullRequest/pullRequestDiff.logic.ts` with the equivalent local side type.
- `reviewCommentContext.test.ts` retains the source tests at the same pin, changing only the `vite-plus/test` import to `vitest`.
- `commentSubmitShortcut.ts` is copied from `apps/web/src/components/diffs/commentSubmitShortcut.ts` without modification.
- `pierre-parser.patch` retains the `dist/utils/parsePatchFiles.js` and package-export hunks of T3's `patches/@pierre__diffs@1.7.0-beta.4.patch` at the same pin. The other hunks change T3's editor and are outside this extraction. Pierre Diffs `1.7.0-beta.4` is an Apache-2.0 dependency, with publisher notice in its installed `LICENSE.md`; the lockfile pins its tarball and transitive packages.
- `useCodeViewFileReveal.ts` and `useCodeViewScrollRestore.ts` are copied from `apps/web/src/components/diffs/`. Their tests change only `vite-plus/test` to `vitest`.
- `StyledDiffCodeView.tsx` retains the CSS and layout metrics from `apps/web/src/components/diffs/StyledDiffCodeView.tsx` and uses English accessibility labels and Room classes. The optional worker pool is disabled for this extraction, which uses the Pierre viewer's browser rendering path.
- `diffSurfaceTheme.ts` contains the `DIFF_SURFACE_THEME_UNSAFE_CSS` export from `apps/web/src/lib/diffRendering.ts`. `codeViewTypes.ts` re-exports the installed Pierre types for the Room adapter.
- The Room wrapper uses these primitives and renders its own exact-result workflow. It does not import provider, editor, speech, translation, or pull-request application bindings.
