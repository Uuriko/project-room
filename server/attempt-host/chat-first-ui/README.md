# Isolated chat-first review

This loopback fixture uses a disposable Git repository and the existing RoomStore commands to exercise chat, activity, Git evidence, correction and exact-version acceptance. The producer follows a deterministic script. The native Codex fixture is a separate execution test. Each browser fixture starts with an empty room and a failing parser test.

From the Room checkout:

```sh
npm ci --workspaces=false --ignore-scripts --prefix vendor/t3/effect-codex-app-server
npm ci --workspaces=false --prefix vendor/t3/review
vendor/t3/effect-codex-app-server/node_modules/.bin/vite build --config server/attempt-host/chat-first-ui/vite.config.mjs
node --experimental-sqlite server/attempt-host/chat-first-fixture.mjs
```

Open the printed loopback URL. Send “Fix blank quantities and add a test.” Review the added guard, comment on a changed line, and request changes. Open the replacement revision, review the additional missing-value case and accept it. The old version remains inspectable and cannot accept the new revision.

With the project's Playwright and Chromium installed:

```sh
node --experimental-sqlite --test server/attempt-host/chat-first-browser.mjs
vendor/t3/effect-codex-app-server/node_modules/.bin/vitest run --config server/attempt-host/review-ui/vite.config.mjs
vendor/t3/effect-codex-app-server/node_modules/.bin/vitest run --root . --config server/attempt-host/ui/vite.config.mjs server/attempt-host/chat-ui/chat.test.tsx vendor/buzz/activity-presentation/activity-presentation.test.ts
```

The browser test also accepts `ROOM_TEST_PLAYWRIGHT_MODULE` for an existing installation and `ROOM_TEST_CHROMIUM_PATH` for a test browser. Release the preview with Ctrl+C, which closes SQLite and removes the disposable repository. This route is isolated to the fixture and is not registered in the serving app.
