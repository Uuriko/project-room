# Exact revision review

`ReviewView` accepts the verified full revision and one Git patch per file. Its two controls call the Room adapter with that revision. A changed line opens an inline draft. Add one or more comments before requesting changes. The payload includes the exact side, line and donor-derived excerpt. The component's local draft state resets if a different revision is shown.

Room owns authentication, evidence version checks and decision persistence. The component announces success only after the decision callback resolves. An endpoint that refuses a stale or unauthorized decision should reject its callback.

Install the pinned parser dependency and its upstream extraction patch, then use the existing attempt UI's installed test runner.

```sh
npm ci --workspaces=false --prefix vendor/t3/review
vendor/t3/effect-codex-app-server/node_modules/.bin/vitest run --config server/attempt-host/review-ui/vite.config.mjs
```
