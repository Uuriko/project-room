# Authenticated workspace preview

Run `npm run preview:attempt-host:workspace` to open the signed-in workspace in a visible local Chromium window. The preview uses a disposable Room with two seeded agent conversations and a separate human note. It connects to no real agent or account. Use the window that opens to retain the disposable browser session. Closing the tab or pressing Ctrl+C removes its local database.

After editing the frontend, run `npm run build:attempt-host:preview` before starting the preview. Use `npm run preview:attempt-host:workspace -- --smoke` to verify the same fixture headlessly. If needed, set `ROOM_TEST_CHROMIUM_PATH` to an installed Chromium executable.

# Linux attempt process control

`linux-cgroup.sh` is a supervisor-only command for a Linux execution host. It controls one cgroup v2 leaf for one attempt. The supervisor and its Room grant clock run outside the leaf.

```sh
sh server/attempt-host/linux-cgroup.sh create "$delegated_root" "$attempt_id"
sh server/attempt-host/linux-cgroup.sh start "$delegated_root" "$attempt_id" <worker-launcher> <arguments>
sh server/attempt-host/linux-cgroup.sh freeze "$delegated_root" "$attempt_id"
sh server/attempt-host/linux-cgroup.sh state "$delegated_root" "$attempt_id"
sh server/attempt-host/linux-cgroup.sh resume "$delegated_root" "$attempt_id"
sh server/attempt-host/linux-cgroup.sh stop "$delegated_root" "$attempt_id"
sh server/attempt-host/linux-cgroup.sh remove "$delegated_root" "$attempt_id"
```

The caller supplies a supervisor-owned delegated subtree and an internal ID prefixed `room-attempt-`. `start` joins the cgroup before executing the supplied launcher. The launcher is a host-owned argv vector. Supply separate worktree and network isolation in that launcher. Keep the worker unable to write to the cgroup hierarchy. Keep the worker out of any privilege context that can change its membership.

The supervisor serializes launch with lifecycle commands and closes admission before stop. `freeze` returns successfully when the kernel reports `frozen 1`. `stop` freezes the leaf, requests a kernel kill, and returns successfully when the kernel reports `populated 0`. Leave the stopped leaf in place until the supervisor is ready to remove it. Treat a timeout, a missing cgroup, or a failed operation as an unresolved host outcome.

The helper has no Room routes or permission model. Attach it under the provider launch boundary and bind the internal attempt ID to the authoritative Room attempt. The same supervisor must surface confirmed states and keep user-visible approvals and result submission fenced on lost authority.

## Code review in the signed-in Result reader

A self-hosted Node instance can opt in with `ROOM_CODE_REVIEW_ENABLED=1`. The ordinary Result view loads the diff after it reads an exact authorized submission. The raw submission, existing review actions, and the separate request preview have their own paths. Unset the setting and restart to return to the standard text reader on reload. This rollback uses the same database.

Build the checked-in assets with `npm run build:room-code-review` using the existing pinned React, T3 review, and cmdk dependencies. The renderer bundle and its notices are part of the exact runtime package. Verify through ordinary sign-in with `node --experimental-sqlite --test server/attempt-host/normal-room-code-review-browser.mjs`. Set `ROOM_CODE_REVIEW_PACKAGE_PATH` to an absolute exact package directory to run the same browser checks using the packaged assets.
