# Room attempt approval fixture

The screen uses the adopted ComposerPendingApprovalActions component. Build it inside the isolated Room checkout and serve its ignored `dist/` directory over the same origin as the authorized Room attempt endpoints. GET `/attempt` supplies the latest projection. POST `/attempt/approval` submits the exact attempt ID, request ID and one decision. The screen refreshes the projection after the reply and never infers delivery from a successful POST.

From the Room source root:

```sh
vendor=vendor/t3/effect-codex-app-server
ui=server/attempt-host/ui
(cd "$vendor" && npm ci --workspaces=false --ignore-scripts --no-audit --no-fund)
"$vendor/node_modules/.bin/vitest" run --config "$ui/vite.config.mjs"
"$vendor/node_modules/.bin/vite" build --config "$ui/vite.config.mjs"
node "$ui/replay.mjs"
```

The final command prints the local visual replay URL. The replay checks HTTP and screen behavior against the contract. An integrated candidate supplies its own authorization, process state and Codex transport.
