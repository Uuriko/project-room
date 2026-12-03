# Isolated chat-first review

This loopback fixture uses a disposable Git repository and the existing RoomStore commands to exercise chat, activity, Git evidence, correction and exact-version acceptance. The producer follows a deterministic script. The native Codex fixture is a separate execution test. The Git task starts unassigned with a failing parser test. Each room is seeded with two versions of a Markdown result and a sandboxed HTML preview for Find and historical review.

From the Room checkout:

```sh
npm ci --workspaces=false --ignore-scripts --prefix vendor/t3/effect-codex-app-server
npm ci --workspaces=false --prefix vendor/t3/review
npm ci --workspaces=false --ignore-scripts --prefix vendor/cmdk
vendor/t3/effect-codex-app-server/node_modules/.bin/vite build --config server/attempt-host/chat-first-ui/vite.config.mjs
node --experimental-sqlite server/attempt-host/chat-first-fixture.mjs
```

Open the printed loopback URL. Send “Fix blank quantities and add a test.” Review the added guard, comment on a changed line, and request changes. Open the replacement revision, review the additional missing-value case and accept it. The old version remains inspectable and cannot accept the new revision.

In the qualified offline Linux guest, the same fixture supports `npm run preview:attempt-host:chat -- --native MODEL_SOURCE DELEGATED_ROOT HELPER`. Supply the absolute paths from the guest's native qualification setup.

Open **Find** with the button or Cmd/Ctrl+K. Search “Import guide” and select its task, message, and either exact Result. Both Markdown versions have identical bytes, so the version and receipt still matter. Search “Parser preview” for the other renderer. Review accepts or requests changes against the selected completion and evidence with the current task revision. The original Git URL remains available for earlier fixture callers.

With the project's Playwright and Chromium installed:

```sh
node --experimental-sqlite --test server/attempt-host/chat-first-browser.mjs server/attempt-host/find-result-browser.mjs
vendor/t3/effect-codex-app-server/node_modules/.bin/vitest run --config server/attempt-host/review-ui/vite.config.mjs
vendor/t3/effect-codex-app-server/node_modules/.bin/vitest run --root . --config server/attempt-host/ui/vite.config.mjs server/attempt-host/chat-ui/chat.test.tsx vendor/buzz/activity-presentation/activity-presentation.test.ts
```

The browser tests also accept `ROOM_TEST_PLAYWRIGHT_MODULE` for an existing installation and `ROOM_TEST_CHROMIUM_PATH` for a test browser. Release the preview with Ctrl+C, which closes SQLite and removes the disposable repository. This route is isolated to the fixture and is not registered in the serving app.
