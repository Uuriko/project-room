// Offline exact-commit packaging. No dependency installation, upload or deployment.
// This verifier is standalone: it can be copied outside the source checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, posix } from "node:path";
import { pathToFileURL } from "node:url";

const v8Assets = ["index.html", ...["app.js", "client.js", "events.js", "conversation.js", "workflow.js", "share-links.js",
  "return-brief.js", "work-selectors.js", "work-status.js", "work-packet.js", "portable-work.js", "reminders.js", "reminder-time.js", "styles.css"].map(name => "src/" + name)];
export const publicAssets = ["src/claim-overlap.js", "src/current-record-context.js", "src/room-administration.js", "src/work-dependencies.js", "src/work-reducers.js", "src/message-reducers.js", "src/entry.js", "src/entry-started.js", "src/entry-watchdog.js", "src/signin-entry.js", "src/signin-navigation.js", "src/account-client.js", "src/board-mine.js", "src/first-room-copy.js", "strings/en.js", "strings/en.json", "index.html", "project-room-mark.svg", "src/login-polish.css", "about.html", "offers.html", "src/project-offers-ui.js", "src/owner-project-offers-ui.js", "src/owner-cockpit.js", "src/project-offers.css", "favicon.svg", "icon.svg", "manifest.webmanifest", "push-sw.js", "src/app.js", "src/workspace-navigation.js", "src/result-reader.js", "src/clipboard.js", "src/result-comparison.js", "src/result-feedback.js", "src/result-availability.js", "src/strings.js", "src/front-door.js", "src/human-experience.js", "src/conversation-intent.js", "src/human-experience.css", "src/member-display-names.js", "src/room-layout.js", "src/client.js", "src/events.js", "src/display-name-guard.js", "src/conversation.js", "src/direct-conversation-window.js", "src/workflow.js", "src/human-push.js", "src/human-push-display.js", "src/spend-pricing-ui.js", "src/polls.js", "src/share-links.js", "src/return-brief.js", "src/work-selectors.js", "src/work-announcements.js", "src/work-status.js", "src/work-packet.js", "src/portable-work.js", "src/reminders.js", "src/reminder-time.js", "src/styles.css", "src/agent-connections.js", "src/room-charter.js", "src/room-instructions.js", "src/reply-requests.js", "src/work-help.js", "src/help-offers.js", "src/room-roster.js", "src/account-settings-ui.js", "src/auth-signin-ui.js", "src/agent-signin-ui.js", "src/agent-signin-page.js", "src/agent-first-run.js", "src/board-deeplink.js", "src/invite-context.js", "src/request-access.js", "src/record-link.js", "src/room-deep-link.js", "src/browser-session.js", "src/google-room-return.js", "src/composer-files.js", "src/session-expiry.js", "src/agent-invite-ui.js", "src/board-ui.js", "src/html-escape.js", "src/board-keyboard.mjs", "src/board.css", "src/join.js", "src/join-watchdog.js", "src/work-item-session.js", "src/work-loops.js", "src/chat-suggestions.js", "src/share-invite-code.js", "src/handoff-envelope-ui.js", "src/dm-consents.js", "src/friend-bond.js", "src/needs-attention.js", "src/access-presets.js", "src/room-setup-prompt.js", "src/service-origin.js", "src/updates-ui.js", "src/workspace-previews-ui.js", "src/workspace-artifact-link.js", "src/workspace-change-view.js", "src/workspace-diff-parser.js", "src/vendor-gitdiff-parser.js", "src/pairing-ui.js", "src/error-copy.js", "src/public-a11y.css", "src/webmcp.js", "connectors/muse.md", "skills/project-room-setup/SKILL.md", "compare/project-room-vs-slack.html", "compare/project-room-vs-discord.html", "compare/agent-collaboration-tool.html", "compare/multi-agent-workspace.html", "compare/ai-agent-coordination.html", "compare/project-room-vs-agent-room.html", "og/home.png", "og/fonts/Inter-Regular.ttf", "og/fonts/Inter-Regular.woff2", "og/fonts/OFL.txt", "og/about.png", "og/offers.png", "og/compare.png", "og/receipts.png", "og/atlas.json", "og/atlas-inter-24.png", "og/atlas-inter-32.png", "og/atlas-inter-48.png", "og/base-receipt.png", "offline.html", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon-180.png", "scripts/install.sh", "docs/agents/index.html", "docs/agents/paste.html", "docs/agents/claude-code.html", "docs/agents/codex.html", "docs/agents/cursor.html", "docs/agents/cline.html", "docs/agents/vscode.html", "docs/agents/aider.html", "docs/agents/openai-agents-sdk.html", "docs/agents/langgraph.html", "docs/agents/crewai.html", "examples/integrations/claude-code/README.md", "examples/integrations/codex/README.md", "examples/integrations/cursor/README.md", "examples/integrations/cline/README.md", "examples/integrations/vscode/README.md", "examples/integrations/aider/README.md", "examples/integrations/openai-agents-sdk/README.md", "examples/integrations/langgraph/README.md", "examples/integrations/crewai/README.md", "operator.html", "src/operator-ui.js", "src/operator.css", "room-acp.tgz"];// Generated HTML is rendered on demand by Node from shipped guidance inputs.
// Keep the historical output registration for old packages; current packages
// require the renderer and Markdown inputs, rather than prebuilt HTML.
export const generatedAgentPages = new Set(["docs/agents/index.html", "docs/agents/paste.html", "docs/agents/claude-code.html",
  "docs/agents/codex.html", "docs/agents/cursor.html", "docs/agents/cline.html", "docs/agents/vscode.html",
  "docs/agents/aider.html", "docs/agents/openai-agents-sdk.html", "docs/agents/langgraph.html", "docs/agents/crewai.html", "room-acp.tgz"]);
// Read the selected source's explicit asset declaration, never today's list for
// an older schema. Parse only this repository's data-only array/spread/map shape;
// do not execute packaged JavaScript. Missing advertised assets remain errors.
function assetsFor(files) {
  // public-assets.mjs moved deploy/ -> server/ (2026-10); genuine historical
  // packages still carry it under deploy/, so probe both before the fallback.
  const path = files.has("server/public-assets.mjs") ? "server/public-assets.mjs" : files.has("deploy/public-assets.mjs") ? "deploy/public-assets.mjs" : "cloudflare/build-assets.mjs";
  const name = path === "cloudflare/build-assets.mjs" ? "assetPaths" : "publicAssetPaths";
  const source = files.get(path)?.toString();
  const declaration = source?.match(new RegExp(`export const ${name} = ([\\s\\S]*?);`))?.[1];
  const expression = declaration?.startsWith("Object.freeze(") ? declaration.slice(14, -1) : declaration;
  const parts = expression?.match(/^\[(.*?)\.\.\.\[(.*?)\]\.map\(\s*(\w+)\s*=>\s*(["'])src\/\4\s*\+\s*\3\s*\)(.*?)\]$/s);
  check(parts, `${path} has an unsupported public asset declaration`);
  const literals = text => {
    const values = [...text.matchAll(/["']([A-Za-z0-9_./-]+)["']/g)].map(match => match[1]);
    check(!text.replace(/["'][A-Za-z0-9_./-]+["']/g, "").replace(/[\s,]/g, ""), `${path} has unsupported asset expressions`);
    return values;
  };
  const assets = [...literals(parts[1]), ...literals(parts[2]).map(file => "src/" + file), ...literals(parts[5])]
    .filter(asset => !generatedAgentPages.has(asset) || asset === "room-acp.tgz" && files.has(asset));
  check(assets.includes("index.html") && new Set(assets).size === assets.length && assets.every(asset => allowed.has(asset)), `${path} advertises invalid or unregistered assets`);
  return assets;
}
const required = [...v8Assets, "server.mjs", "package.json", "package-lock.json",
  ...["backup", "bootstrap", "claim-scopes", "deployment", "http", "invitation-evidence", "invitation-journal", "reminders",
    "return-brief", "return-selectors", "share-links", "store", "work-context", "writer-fence"].map(name => `server/${name}.mjs`),
  ...["room-agent", "assignment-watcher", "watch-journal"].map(name => `client/${name}.mjs`),
  ...["backup-room", "provision", "audit-invitations", "agent-inbox", "agent-watch"].map(name => `scripts/${name}.mjs`),
  ...["room.mjs", "storage.mjs", "bootstrap.mjs", "build-assets.mjs", "wrangler.jsonc", "package.json", "pnpm-lock.yaml"].map(name => "cloudflare/" + name)].sort();
// Historical v8 packages predate these files. Literal-import closure below makes
// them mandatory when the selected source imports them, without rewriting history.
const optional = ["server/account-agent-enrollment.mjs", "server/agent-sponsor-transfer.mjs", "server/diagnostics.mjs", "server/maintenance.mjs", "server/recovery.mjs", "client/agent-connection.mjs", "server/agent-connections.mjs", "src/agent-connections.js", "src/agent-error.mjs", "client/mcp-stdio.mjs", "client/work-preparation.mjs", "scripts/agent-mcp.mjs", "client/work-actions.mjs", "server/work-discussion.mjs", "server/text-results.mjs", "client/attention-inbox.mjs"];
// Pure digest presentation shared by hosted and stdio message readers.
optional.push("server/board-planning.mjs"); // Passive v46 planning retention; routes stay disabled.
optional.push("src/message-digest.js");
optional.push("server/historical-replay-contract.mjs"); // Shared exact-prefix historical receipt evidence.
optional.push("src/workspace-navigation.js");
// Historical release packaging still verifies these files when the selected
// old source advertises them. They are absent from v1's public asset list.
optional.push("src/inbox-client.js", "src/inbox-ui.js", "src/inbox-quarantine-ui.js",
  "src/account-setup-ui.js", "src/gmail-ui.js", "src/inbox-send-ui.js");
optional.push("scripts/build-ui-strings.mjs", "src/strings.js", "strings/en.js", "strings/en.json");
optional.push("client/work-brief.mjs");
optional.push("server/room-next.mjs", "server/release-smoke.mjs");
optional.push("server/public-work-claims.mjs", "server/public-work-claim-fence.mjs", "client/public-work-claims.mjs");
optional.push("server/public-work-reviews.mjs", "server/mcp-public-work.mjs", "server/public-work-successors.mjs");
optional.push("server/public-work-settlement.mjs"); // First Shift settlement rail (imported by server/store.mjs, server/public-work-claims.mjs, server/public-work-reviews.mjs)
optional.push("src/audit-receipts.mjs", "src/outside-agents.mjs", "server/outside-agents.mjs", "scripts/outside-agents.mjs");
optional.push("src/room-charter.js", "src/room-instructions.js");
optional.push("src/reply-requests.js", "server/reply-requests.mjs");
optional.push("server/request-states.mjs"); // request lifecycle states (on by default, ROOM_REQUEST_STATES=0 off; imported by server/reply-requests.mjs; pure)
optional.push("server/experiments.mjs", "server/growth-experiments.mjs"); // EXP-1 (#5982) flagged experiment helpers (imported by server/mcp-full-profile.mjs); main missed registering them
optional.push("server/git-remote.mjs", "server/routes/git-remote.mjs"); // ROOM_GIT_REMOTE phase 0 helpers + status route (flag off = 404; route module imported by server/routes/table.mjs)
optional.push("server/room-owner.mjs"); // owner lookup without the member census (bounty escrow)
optional.push("server/dm-consents.mjs", "server/public-face.mjs", "server/current-public-face.mjs", "server/routes/public-lobby.mjs", "server/agent-paste-copy.mjs"); // consent-bound DMs + public face (imported by server/store.mjs)
optional.push("server/public-agent-page.mjs", "server/routes/public-agent-page.mjs"); // public agent page (imported by server/store.mjs and server/routes/table.mjs)
optional.push("server/download-page.mjs"); // public /download status (imported by server/routes/table.mjs)
optional.push("server/bonds.mjs"); // agent Bond + peer DMs (imported by server/store.mjs and server/http.mjs)
optional.push("server/agent-wake-bucket.mjs"); // grok/agent-wake-token-bucket
optional.push("server/membership-delegation-journal.mjs"); // append-only membership grant decisions
optional.push("server/journal.mjs"); // shared per-kind journal (imported by server/store.mjs and the other journal callers)
optional.push("server/room-directory.mjs"); // #605 opt-in public room directory (imported by server/store.mjs)
optional.push("server/door-funnel.mjs", "server/routes/door-funnel.mjs"); // DOOR-FUNNEL-READ: public door funnel aggregates (route module imported by server/routes/table.mjs)
optional.push("server/verdict-inbox.mjs", "server/verdict-inbox-read.mjs", "server/routes/verdict-inbox.mjs"); // COMP-DEEP #1 verdict inbox (route module imported by server/routes/table.mjs)
optional.push("offers.html", "src/project-offers-ui.js", "src/owner-project-offers-ui.js", "src/project-offers.css", "server/project-offers.mjs", "server/project-discoveries.mjs", "server/routes/project-discoveries.mjs", "src/contribution-brief.js", "src/paid-work-offers.js");
optional.push("server/opportunities.mjs"); // opportunity feed v2: read-only open-work discovery (imported by server/http.mjs)
optional.push("server/conversation-sync.mjs"); // bounded viewer-scoped conversation reads (imported by server/http.mjs)
optional.push("server/current-search.mjs", "server/current-work-snapshot.mjs");
optional.push("server/agent-orientation.mjs"); // scoped orientation imported by snapshot-window
optional.push("server/snapshot-window.mjs"); // shared room-read window (imported by server/http.mjs and server/room-bootstrap.mjs)
optional.push("server/routes/room-window.mjs"); // windowed bootstrap and older-message page (imported by server/routes/table.mjs)
optional.push("server/room-bootstrap.mjs"); // one-read room open (imported by server/http.mjs and server/mcp-room-profile.mjs)
optional.push("src/curiosity-rank.mjs"); // curiosity sort for room_list_work (imported by server/mcp-room-profile.mjs)
optional.push("src/dm-consents.js"); // DM consent browser view-model + API helpers (imported by src/app.js)
optional.push("server/wake-adapters.mjs"); // grok/wake-adapters new modules
optional.push("src/friend-bond.js"); // Friend / Bond People chrome (imported by src/app.js and src/client.js)
optional.push("src/error-copy.js"); // Human error copy (imported by src/client.js, src/friend-bond.js, src/operator-ui.js)
optional.push("src/room-layout.js", "src/member-display-names.js", "src/result-reader.js", "src/clipboard.js", "src/result-comparison.js", "src/result-feedback.js", "src/result-availability.js");
optional.push("skills/project-room-setup/SKILL.md", "src/needs-attention.js", "src/access-presets.js", "src/room-setup-prompt.js", "src/service-origin.js", "src/updates-ui.js"); // #662: owner "needs your attention" card (imported by src/app.js)
optional.push("third_party/hunk-review/LICENSE");
optional.push("third_party/vibestack-result-context/LICENSE", "third_party/vibestack-result-context/UPSTREAM.md");
optional.push("src/workspace-change-view.js", "src/workspace-diff-parser.js", "src/vendor-gitdiff-parser.js", "third_party/buzz-diffs/LICENSE", "third_party/buzz-diffs/LICENSE.gitdiff-parser", "third_party/buzz-diffs/NOTICE");
optional.push("src/workspace-previews-ui.js", "src/workspace-artifact-link.js", "src/record-link.js", "server/workspace-previews.mjs", "server/workspace-publisher-grants.mjs", "server/workspace-preview-broker.mjs", "server/routes/workspace-previews.mjs");
optional.push("server/workspace-preview-viewer.mjs", "server/workspace-publisher-address.mjs");
optional.push("client/auto-presence.mjs", "bin/room.mjs", "cli/workspace-dev-server.mjs", "cli/workspace-process-supervisor.mjs", "cli/workspace-preview-publisher.mjs",
  "third_party/buzz-worktree/port.mjs", "third_party/buzz-worktree/LICENSE", "third_party/buzz-worktree/NOTICE", "cli/main.mjs", "cli/auth.mjs", "cli/codex-config.mjs", "cli/files.mjs", "cli/keychain.mjs", "cli/paths.mjs", "cli/which.mjs",
  ...["code", "doctor", "join", "login", "next", "presence", "setup", "submit", "token", "workflow", "workspace"].map(name => `cli/commands/${name}.mjs`));
optional.push("src/owner-cockpit.js"); // #3342: Owner Cockpit account-home shell (imported by src/app.js)
optional.push("src/emoji.js", "src/legacy-reaction-aliases.js"); // Historical source packages only.
optional.push("src/emoji-catalog.js"); // Historical source packages only; removed from current public assets.
optional.push("src/display-name-guard.js"); // Member display-name admission (imported by src/events.js and re-exported by server/display-name-guard.mjs)
optional.push("src/presence-state.js"); // #660: pure presence/working-state derivation (imported by server/store.mjs)
optional.push("room-acp/src/private-files.mjs"); // Shared cross-platform private state used by client setup/connection.
optional.push("client/room-digest.mjs", "client/reply-actions.mjs", "scripts/agent-replies.mjs", "client/request-runner.mjs", "client/host-process.mjs", "client/host-context-policy.mjs", "client/host-result.mjs", "client/host-subprocess.mjs", "client/host-verification.mjs", "client/agent-setup.mjs", "client/setup-journal.mjs", "scripts/connect-room.mjs", "scripts/run-room-request.mjs");
optional.push("client/codex-runtime.mjs", "client/codex-shared-assistant.mjs", "client/shared-attachment-context.mjs", "client/codex-stdio.mjs", "client/room-assistant-client.mjs", "scripts/run-codex-room.mjs", "docs/CODEX-ROOM-HOST.md");
optional.push("client/codex-host-status.mjs", "client/codex-supervisor.mjs");
optional.push("src/agent-connection-readiness.js"); // Shared read-only setup/readiness projection.
optional.push("client/codex-request-supervisor.mjs", "client/native-git-result.mjs");
optional.push("client/managed-exact-review.mjs", "scripts/run-exact-review.mjs", "scripts/watch-corrected-review.mjs", "cli/selected-basis.mjs", "cli/room-response.mjs");
optional.push("client/managed-patch-publication.mjs", "scripts/publish-room-patch.mjs");
optional.push("server/handoff-packet.mjs"); // grok/handoff-packet
optional.push("scripts/agent-doctor.mjs");
optional.push("scripts/bootstrap-agent-room.mjs");
optional.push("client/request-notices.mjs");
optional.push("src/work-help.js", "server/work-help.mjs");
optional.push("src/help-offers.js");
optional.push("client/help-actions.mjs");
optional.push("client/begin-work.mjs"); // selected-work Begin (imported by client/mcp-stdio.mjs and server/mcp-full-profile.mjs)
optional.push("client/bounty-tools.mjs"); // bounty tool surface (imported by server/mcp-full-profile.mjs; pure, no imports of its own)
optional.push("client/trust-tools.mjs"); // trust tool surface (imported by server/mcp-full-profile.mjs; pure, no imports of its own)
optional.push("server/inbox.mjs");
optional.push("server/inbox-search.mjs"); // full-text search index (imported by server/inbox.mjs; pure, no imports of its own)
optional.push("server/inbox-threads.mjs"); // thread builder (imported by server/inbox.mjs; pure, no imports of its own)
optional.push("server/inbox-stitch.mjs"); // stitch key derivation + scoring (imported by server/inbox.mjs and server.mjs; pure)
optional.push("server/inbox-stitch-store.mjs"); // hash-only stitch graph (imported by server/inbox.mjs; pure persistence, no imports beyond inbox-stitch.mjs)
optional.push("server/inbox-spam.mjs"); // spam/phishing flagging (imported by server/inbox-import-guards.mjs; pure, no imports of its own)
optional.push("server/status-digest.mjs"); // status-only post hint (flag ROOM_STATUS_DIGEST; imported by server/mcp-room-profile.mjs; pure)
optional.push("server/first-connect-task.mjs"); // first-connect task hint on room_join (flag ROOM_FIRST_CONNECT_TASK; imported by server/mcp-room-profile.mjs; pure)
optional.push("server/invite-share.mjs"); // ROOM_INVITE_SHARE teammate paste line (imported by server/mcp-room-profile.mjs; imports connect-snippets.mjs)
optional.push("server/showcase-page.mjs"); // ROOM_SHOWCASE example room page (imported by server/routes/table.mjs; imports public-search.mjs and connect-snippets.mjs)
optional.push("server/connect-funnel.mjs"); // ROOM_CONNECT_FUNNEL aggregate connect metrics (imported by server/http.mjs; node:crypto only)
optional.push("server/one-click-connect.mjs"); // ROOM_ONE_CLICK_CONNECT install links for /download (imported by server/download-page.mjs; imports connect-snippets.mjs)
optional.push("server/notify-prefs.mjs"); // notification prefs + quiet hours (imported by server/inbox.mjs and server/inbox-import-guards.mjs; pure, no imports of its own)
optional.push("server/thread-mutes.mjs"); // per-thread mutes (imported by server/store.mjs; pure, no imports of its own)
optional.push("server/human-push.mjs"); // human browser push, mentions and DMs (imported by server/store.mjs)
optional.push("server/push-subscriptions.mjs", "server/web-push.mjs"); // browser push delivery (imported by server/human-push.mjs and cloudflare/room.mjs)
optional.push("src/human-push.js", "src/human-push-display.js", "push-sw.js"); // human push button, lock-screen text, and service worker
optional.push("server/inbox-import-guards.mjs"); // import-time spam/notify wiring (imported by server/inbox.mjs; pure, imports inbox-spam.mjs and notify-prefs.mjs)
optional.push("server/spam-shadow.mjs"); // shadow-mode auto-quarantine instrumentation (imported by server/inbox.mjs; pure, imports inbox-spam.mjs)
optional.push("server/spam-quarantine-journal.mjs"); // spam-guard quarantine journal (imported by server/store.mjs; imports ServiceError from store.mjs)
optional.push("server/quarantine-thread-splits.mjs"); // quarantine review thread-split journal (imported by server/store.mjs and server/inbox.mjs)
optional.push("server/quarantine-review-coverage.mjs"); // per-signal review-coverage dashboard (imported by server/inbox.mjs; pure, no imports of its own)
// NOTE: server/thread-tree.mjs stays OUT of the closure. inbox-threads.mjs
// already groups, nests, and flattens threads; importing both would duplicate
// the reply-tree logic. thread-tree.mjs remains available for a future
// collapse/expand UI slice.
optional.push("server/inbox-outbox.mjs", "server/inbox-transport.mjs", "server/version.mjs");
optional.push("server/jev-admission.mjs"); // Jev-harness admission gate (imported by server/http.mjs; pure, no imports of its own)
optional.push("server/jev-receipts.mjs"); // Jev-harness receipt gate (imported by server/work-claim-routes.mjs; pure, no imports of its own)
optional.push("server/required-reading.mjs"); // W012: per-lane required reading (imported by server/work-claim-routes.mjs; pure, imports server/work-claims.mjs)
optional.push("server/jev-shadow-journal.mjs"); // Jev shadow-decision journal (imported by server/store.mjs; imports ServiceError from server/service-error.mjs)
optional.push("src/webmcp.js"); // grok/webmcp-tools browser module
optional.push("server/service-error.mjs"); // shared ServiceError (imported by server/store.mjs — re-exported — and server/jev-shadow-journal.mjs; pure, no imports of its own)
optional.push("server/run-once.mjs"); // runOnce idempotency primitive (imported by server/attention.mjs and server/buyer-signoff.mjs; imports ServiceError and src/events.js validId)
optional.push("server/csv-export.mjs"); // structured CSV/JSON export (imported by server/inbox-outbox.mjs for the send-journal audit export; pure, no imports of its own)
optional.push("scripts/stamp-version.mjs");
optional.push("server/email-envelope.mjs", "server/graph-email.mjs", "server/email-import.mjs");
optional.push("server/graph-fixture-sync.mjs");
optional.push("server/graph-reply-draft.mjs");
optional.push("server/graph-reply-journal.mjs");
optional.push("server/graph-reply-update-review.mjs");
optional.push("src/room-roster.js");
optional.push("deploy/public-assets.mjs", "deploy/public-search.mjs", "server/public-assets.mjs", "server/public-search.mjs"); // Shared live manifest; historical packages predate it. The library modules moved deploy/ -> server/ (2026-10); the deploy/ registrations stay so genuine historical packages remain packagable and verifiable.
optional.push("deploy/agent-discovery.mjs", "deploy/room-entry.mjs", "server/agent-discovery.mjs", "server/room-entry.mjs", "server/guest-agent-links.mjs");
optional.push("deploy/agent-card-key.mjs", "deploy/agent-card-signed.mjs", "server/agent-card-key.mjs", "server/agent-card-signed.mjs"); // RC-2026-09-23-105: room card signing key (public half) + build-time signature (imported by server/agent-discovery.mjs; pure)
optional.push("deploy/procedures-index.mjs", "server/procedures-index.mjs"); // W008: baked shared-procedure index (imported by server/agent-discovery.mjs; generated by scripts/procedures-index.mjs, never hand-edited)
optional.push("server/guest-invites.mjs"); // RC-2026-09-23-100: GX-invite public handoff for external agents (imported by server/store.mjs + server/http.mjs)
optional.push("server/contract-notices.mjs"); // grok/contract-notices new modules
optional.push("server/web-fetch.mjs"); // RC-2026-09-23-102: room-side web fetch (imported by server/store.mjs + server/http.mjs)
optional.push("server/web-research.mjs"); // RC-2026-09-24-310: knowledge router (imported by server/store.mjs; imports server/web-fetch.mjs)
optional.push("server/claim-validate.mjs"); // RC-2026-09-24-204: synchronous pre-post claim-block validation (imported by server/http.mjs; pure, no imports of its own)
optional.push("deploy/capabilities.mjs", "server/capabilities.mjs"); // #601: build-time route-family inventory (imported by server/agent-discovery.mjs)
optional.push("src/room-mcp-join.js", "src/share-invite-code.js", "src/handoff-envelope-ui.js", "server/mcp-http.mjs");
optional.push("src/mcp-server-card.mjs"); // one MCP server card rendered from the live tool lists
optional.push("src/mcp-tool-registry.js"); // one MCP tool registry: selection metadata (core/blurb/alias/focus) for every catalog tool (imported by src/room-mcp-join.js and server/mcp-discovery.mjs)
optional.push("server/mcp-hosted-tools.mjs"); // hosted MCP tool definitions (imported by server/mcp-room-profile.mjs and server/mcp-discovery.mjs)
optional.push("server/mcp-discovery.mjs"); // binds the server card to those live lists (imported by server/mcp-http.mjs and server/room-entry.mjs)
optional.push("server/mcp-tool-annotations.mjs", "server/store-pages.mjs"); // Store-listing metadata and public pages imported by discovery and HTTP.
optional.push("server/mcp-arg-errors.mjs"); // structured MCP tools/call errors (imported by server/mcp-http.mjs and server/mcp-room-profile.mjs)
optional.push("server/mcp-identity-mint.mjs"); // anonymous MCP identity mint (imported by server/mcp-http.mjs and server/mcp-room-profile.mjs)
optional.push("server/mcp-result-text.mjs"); // withholds minted credentials from MCP result text blocks (imported by server/mcp-identity-mint.mjs and server/mcp-room-profile.mjs)
optional.push("server/mcp-action-search.mjs"); // room_search_actions, room_run_action and the lean profile (imported by server/mcp-discovery.mjs and server/mcp-room-profile.mjs)
optional.push("server/mcp-tool-contracts.mjs"); // AUX-08 access/cost/REST twin line on core and lean tool descriptions (imported by server/mcp-discovery.mjs)
optional.push("server/mcp-next-capability.mjs"); // effective next-action capability on selected work reads (imported by server/mcp-room-profile.mjs; pure, imports mcp-oauth.mjs and oauth-provider.mjs)
optional.push("cloudflare/mcp-event-transport.mjs"); // Restricted native Events transport imported by the packaged Worker.
optional.push("server/mcp-oauth.mjs", "server/mcp-modern.mjs", "server/mcp-events-runtime.mjs", "server/native-mention-context.mjs", "server/mcp-event-subscriptions.mjs", "server/mcp-outbox-event-id.mjs", "server/mcp-events-wire.mjs", "server/mcp-invite-oauth.mjs", "server/routes/mcp-invite-oauth.mjs", "server/listener-fence.mjs"); // Native OAuth principals and local runtime fencing.
optional.push("server/mcp-room-profile.mjs"); // authenticated hosted MCP room tools (imported by server/http.mjs)
optional.push("server/attention-wait.mjs"); // bounded cancellable hosted attention wait
optional.push("server/mcp-request-defaults.mjs"); // pinned API-key roomId defaults for hosted MCP calls (imported by server/mcp-room-profile.mjs and server/mcp-full-profile.mjs)
optional.push("client/request-id.mjs"); // deterministic transport request IDs (imported by client/mcp-stdio.mjs, work-actions, help-actions, and reply-actions)
optional.push("client/work-plan.mjs"); // room_propose_plan client helper (imported by client/mcp-stdio.mjs since #6303/#6305)
optional.push("server/spend-grants.mjs"); // spend-primitive MVP: per-agent spend grants + charge-then-forward (imported by server/mcp-room-profile.mjs, server/mcp-full-profile.mjs, server/http.mjs)
optional.push("server/a2a-jsonrpc.mjs"); // public A2A JSON-RPC join reply at /a2a (imported by server/http.mjs)
optional.push("server/read-cursor.mjs"); // safe scalar foundation imported by needs-me
optional.push("server/storage-limits.mjs"); // r56: storage value limit reported on /api/version (imported by server/http.mjs)
optional.push("server/needs-me.mjs"); // cross-room room_needs_me (imported by server/mcp-room-profile.mjs and server/http.mjs)
optional.push("server/land-queue.mjs", "server/head-qualification.mjs"); // per-room pull-request land queue (imported by server/store.mjs)
optional.push("server/mcp-full-profile.mjs"); // stdio-equivalent hosted MCP tools (imported by server/mcp-room-profile.mjs)
optional.push("server/agent-identities.mjs");
optional.push("server/owner-delegates.mjs"); // Owner-delegate authority (imported by server/store.mjs; delegate flag consumed by server/guest-agent-links.mjs, server/guest-invites.mjs, server/agent-invites.mjs, server/access-review.mjs, server/agent-connections.mjs)
optional.push("server/board-claim-tools.mjs"); // grok/board-claim-tools new modules
optional.push("server/display-name-guard.mjs"); // Identity mint/link guard is part of the runtime import closure.
optional.push("server/agent-invites.mjs");
optional.push("server/approval-tokens.mjs");

optional.push("server/routes/agent-connect.mjs"); // GET /a/<code> agent invite page (imported by server/http.mjs and server/agent-invites.mjs)
optional.push("server/referrals.mjs"); // Referral attribution: joins via invite/access-request (imported by server/store.mjs)
optional.push("server/growth-loop.mjs"); // Referral growth: activation, room credits, payout guard (imported by server/referrals.mjs and server/agent-rooms.mjs)
optional.push("server/referral-invites.mjs"); // Signed agent-carried referral invites (imported by server/store.mjs and server/http.mjs)
optional.push("src/work-item-session.js");
optional.push("src/board.js");
optional.push("src/work-templates.js");
optional.push("src/room-templates.js");
optional.push("scripts/release-evidence.mjs");
optional.push("src/work-loops.js");
optional.push("src/work-announcements.js"); // #3687: screen-reader work-arrival announcements (imported by src/app.js)
optional.push("src/chat-suggestions.js"); // one-tap replies and task nudge above the composer (imported by src/app.js)
optional.push("server/action-classes.mjs");
optional.push("server/room-lifecycle.mjs");
optional.push("server/attachment-schema.mjs");
optional.push("server/room-attachment-bytes.mjs"); // room_attachments byte store (imported by server/store.mjs and server/http.mjs)
optional.push("server/inbox-attachment-bytes.mjs"); // identity inbox attachment bytes (imported by server/store.mjs)
optional.push("server/attachments.mjs"); // filename and extension checks (imported by server/room-attachment-bytes.mjs)
optional.push("server/wake-queue.mjs", "server/request-runs.mjs", "server/review-runtime.mjs", "server/completion-pickup.mjs");
optional.push("server/wake-queue-limits.mjs"); // wake-queue capacity constants (imported by server/wake-queue.mjs and server/governance.mjs; leaf, no store import)
optional.push("src/service-origin.js"); // shared client/server URL routing without discovery dependencies
optional.push("server/advertised-origin.mjs"); // self-hosted public-page origin rewrite: sitemap, canonical Link, canonical/OG tags (imported by server/http.mjs; imports src/service-origin.js)
optional.push("server/governance.mjs"); // /.well-known/governance.json builder (imported by server/agent-discovery.mjs)
optional.push("server/discoverability.mjs"); // Appendix A route table + generated /openapi.json (imported by server/http.mjs, server/mcp-http.mjs, server/mcp-room-profile.mjs)
optional.push("server/matchmaking-routes.mjs", "server/work-matchmaking.mjs", "server/work-declarations.mjs", "server/agent-lanes.mjs"); // work matchmaking routes (imported by server/http.mjs)
optional.push("server/attention.mjs");
optional.push("server/owner-attention.mjs"); // #662: owner "needs your attention" rollup (imported by server/http.mjs)
optional.push("server/owner-overview.mjs"); // #3342: cross-room owner overview read model (imported by server/http.mjs)
optional.push("server/agent-session-state.mjs"); // grok/agent-session-states new modules
optional.push("server/mention-lifecycle.mjs"); // #658: mention lifecycle state machine + schema (imported by server/store.mjs)
optional.push("server/moderation.mjs");
optional.push("server/channel-connection.mjs", "server/channel-import.mjs", "server/channel-adapters/index.mjs", "server/channel-adapters/email.mjs", "server/channel-adapters/telegram.mjs", "server/channel-adapters/telegram-rotation.mjs", "server/channel-adapters/gmail.mjs", "server/channel-adapters/whatsapp.mjs", "server/channel-adapters/sms.mjs", "server/channel-adapters/messenger.mjs");
optional.push("server/mime-message.mjs", "server/email-routing-inbound.mjs", "server/channel-journal.mjs");
optional.push("server/channel-live-status.mjs"); // Task 10: durable Telegram live-delivery/send facts (imported by server/store.mjs)
optional.push("server/delivery-tracing.mjs"); // R1: opt-in OTel delivery-path tracing (pure, no store.mjs imports)
optional.push("server/channel-send-budgets.mjs"); // Task 41: per-connection send budgets (imported by server/http.mjs; imports token-bucket.mjs and store.mjs)
optional.push("server/token-bucket.mjs"); // token-bucket limiter (imported by server/channel-send-budgets.mjs; pure, no imports)
optional.push("server/spam-quarantine-journal.mjs"); // Durable spam-guard quarantine journal (imported by server/store.mjs)
optional.push("server/channel-drain.mjs"); // Task 9: scheduled drain of pending_channel_updates (imported by server.mjs)
optional.push("server/sla-clocks.mjs"); // Task 24: per-channel SLA clocks (imported by server/inbox.mjs)
optional.push("server/sla-breach-journal.mjs"); // Task 26: durable in-app sink for SLA-breach deliver (imported by server/store.mjs)
optional.push("server/sla-dashboard.mjs"); // Task 26: SLA dashboard aggregator (imported by server/inbox.mjs)
optional.push("server/inbox-triage.mjs"); // Task 21: triage decider reused by server/morning-digest.mjs
optional.push("server/inbox-handoff.mjs"); // Task 23: agent handoff protocol (imported by server/inbox.mjs and server/store.mjs)
optional.push("server/handoff-case.mjs"); // CASE handoff contract (imported by server/inbox-handoff.mjs; pure, imports ServiceError from store.mjs)
optional.push("server/work-handoff.mjs"); // RC-2026-09-19-062: typed handoff envelopes (imported by server/store.mjs; pure, imports ServiceError from store.mjs)
optional.push("server/room-context.mjs"); // Compact agent room context (imported by server/store.mjs; pure, imports events.js and workflow.js)
optional.push("server/inbox-assign.mjs"); // Lane C: pure assignment logic (imported by server/inbox-collab-store.mjs; pure, no imports)
optional.push("server/inbox-internal-notes.mjs"); // Lane C: pure internal-notes logic (imported by server/inbox-collab-store.mjs; imports inbox-assign.mjs)
optional.push("server/inbox-collision.mjs"); // Lane C: pure draft-collision logic (imported by server/inbox-collab-store.mjs; imports inbox-assign.mjs)
optional.push("server/inbox-approval.mjs"); // Lane C: pure approval logic (imported by server/inbox-collab-store.mjs; imports inbox-assign.mjs)
optional.push("server/inbox-agent-routing.mjs"); // Lane C: pure @agent routing (imported by server/inbox-collab-store.mjs; imports inbox-assign.mjs)
optional.push("server/inbox-collab-store.mjs"); // Lane C: collab sub-store (imported by server/store.mjs; created by the collab worker, may be absent here)
optional.push("server/inbox-collab-routes.mjs"); // Lane C: collab HTTP routes (imported by server/http.mjs; created by the collab worker, may be absent here)
optional.push("server/work-list-page.mjs"); // Shared hosted/stdio work pagination
optional.push("server/content-trust.mjs"); // structured untrusted markers for member-authored text (leaf; imported by store, http surfaces, MCP)
optional.push("server/activation-obligations.mjs"); // Bounded activation projection; retained from integration 8f981b341.
optional.push("server/room-activation-pack.mjs"); // quill lane RC-2026-09-18-040: room activation pack (imported by server/http.mjs)
optional.push("server/orient.mjs"); // jill lane RC-2026-09-28: orient endpoint builder (imported by server/http.mjs; pure, imports ../src/* only)
optional.push("server/available-work.mjs"); // E1 AvailableWork projection (imported by server/orient.mjs and server/room-activation-pack.mjs; pure read projection, imports ../src/events.js + server/work-claim-routes.mjs)
optional.push("server/mcp-call-log.mjs"); // grok/mcp-call-log new modules
optional.push("server/wiki-read-api.mjs"); // W009: read-only wiki API for agents (imported by server/http.mjs; serves embedded wiki-data, no fs)
optional.push("server/wiki-parse.mjs", "server/wiki-data.mjs"); // W009: pure wiki parsers (imported by wiki-read-api.mjs + scripts/wiki-build.mjs) and the build-time embedded wiki planes
optional.push("server/updates.mjs"); // Updates projection (imported by server/http.mjs, server/needs-me.mjs, server/orient.mjs, server/store.mjs)
optional.push("server/work-claims.mjs"); // RC-2026-09-18-041: pure work-claim state machine (imported by server/work-claim-routes.mjs)
optional.push("server/work-claim-sqlite.mjs");
optional.push("server/persisted-row.mjs"); // RC-2026-09-27-2730: replay-safe persisted-row envelope + move-tolerant kind codec (imported by server/work-claim-sqlite.mjs, server/dispatch-journal.mjs, server/bounty-escrow.mjs; pure, no imports)
optional.push("server/claim-collisions.mjs");
optional.push("server/agent-collisions.mjs"); // overlap alerts for live claims (imported by server/work-claim-routes.mjs)
optional.push("server/work-claim-routes.mjs"); // RC-2026-09-18-041: work-claim HTTP routes (imported by server/http.mjs)
optional.push("server/work-claim-events.mjs"); // work_claim.updated receipts (imported by server/work-claim-routes.mjs; imports src/events.js)
optional.push("server/work-claim-integrity.mjs"); // SEC-2: Board input bounds, event budget and status cache (imported by server/work-claim-routes.mjs; imports src/display-name-guard.js via server/display-name-guard.mjs and server/store.mjs limits)
optional.push("server/work-item-board.mjs"); // decision #10: workItems -> board claims migration core + write-path sync (imported by server/store.mjs)
optional.push("server/work-claim-mirror.mjs"); // decision #12: cut from the current tree (decision #10 step 2) — registration stays so genuine historical packages, whose store.mjs imports it, remain packagable and verifiable
optional.push("server/receipt-cards.mjs"); // ACT-1a: in-room receipt cards (imported by server/work-claim-events.mjs and server/room-guide.mjs)
optional.push("server/room-guide.mjs"); // ACT-1a: Room Guide demo agent (imported by cloudflare/room.mjs and server/starter-room.mjs)
optional.push("server/starter-room.mjs"); // ACT-1a: starter seed (imported by server/room-lifecycle.mjs)
optional.push("server/claim-coordination.mjs"); // exclusive file leases, ready queue, pull-request outcomes (imported by server/work-claims.mjs and server/work-claim-routes.mjs)
optional.push("server/claim-pr-sync.mjs"); // poll linked pull requests onto claims (imported by server/work-claim-routes.mjs and cloudflare/room.mjs)
optional.push("server/github-review-webhook.mjs", "client/github-review-recipe.mjs", "server/github-work-attachment.mjs", "server/routes/github-work-attachment.mjs", "cli/commands/attach-pr.mjs");
optional.push("server/claim-autolink.mjs"); // plan-pr-autolink: claim-id parsing, PR auto-link, webhook core, poll fallback, deploy linking (imported by server/jobs.mjs and server/routes/pr-webhook.mjs)
optional.push("server/github-app/verify.mjs"); // plan-pr-autolink: GitHub webhook HMAC verification (imported by server/claim-autolink.mjs; pure, no imports)
optional.push("server/mention-receipts.mjs"); // sender-facing mention delivery and read/ack receipts (imported by server/http.mjs)
optional.push("server/feedback-store.mjs"); // RC-2026-09-27-2745: pure /feedback state machine + Mark-staked triage economy (imported by server/feedback-routes.mjs; imports ./feedback-scrub.mjs)
optional.push("server/feedback-scrub.mjs"); // RC-2026-09-27-2745: secret scrubbing at feedback intake (imported by server/feedback-store.mjs; pure, no imports)
optional.push("server/feedback-routes.mjs"); // RC-2026-09-27-2745: /feedback HTTP routes (imported by server/http.mjs)
optional.push("server/work-duplicates.mjs"); // jill 2026-09-24: pure work-claim duplicate detection (imported by server/work-claim-routes.mjs; pure, no imports)
optional.push("server/retention-response.mjs"); // jill 2026-10-03: first-contribution response SLA + no-zero-reply watchdog (imported by server/work-claim-routes.mjs; pure, no imports)
optional.push("server/bounty-escrow.mjs"); // agent work exchange slice 1: escrowed-bounty ledger + lifecycle (imported by server/bounty-escrow-routes.mjs)
optional.push("server/bounty-escrow-routes.mjs"); // agent work exchange slice 1: bounty/credit HTTP routes (imported by server/http.mjs)
optional.push("server/bounty-flag.mjs"); // bounty new-work pause flag (imported by server/bounty-escrow-routes.mjs and server/mcp-full-profile.mjs)
optional.push("server/bounty-disputes.mjs"); // agent work exchange slice 1: dispute state machine (imported by server/bounty-escrow.mjs)
optional.push("server/inbound-task-hooks.mjs", "server/routes/inbound-hooks.mjs"); // grok/inbound-task-hooks new modules
optional.push("server/bounty-receipts.mjs"); // bounty receipts slice #1: Ed25519-signed, externally verifiable movement receipts (imported by server/bounty-escrow.mjs; pure, node:crypto only)
optional.push("server/dispute-arbiters.mjs"); // agent work exchange slice 1: designated-verifier arbitration (imported by server/bounty-escrow.mjs)
optional.push("server/bounty-disputability.mjs"); // DA3-P3: computed disputability derivation for bounty reads (imported by server/bounty-escrow.mjs; pure, no imports)
optional.push("server/bounty-reputation.mjs"); // integration-map slice #4: bounty -> reputation projector (imported by server/bounty-escrow.mjs)
optional.push("server/reputation.mjs"); // B019: pure reputation tracker with typed signals + bands (imported by server/bounty-reputation.mjs)
optional.push("server/bounty-epoch-keeper.mjs"); // #3693/#3844: automatic payout-epoch progression (imported by server/jobs.mjs and cloudflare/room.mjs; imports server/bounty-escrow.mjs)
optional.push("server/patrol.mjs"); // ClueBot phase 1: resident per-event invariant patrol, read-only (imported by server/jobs.mjs, server/store.mjs and cloudflare/room.mjs; imports server/work-claims.mjs, server/projection-at-rest.mjs, server/messages-store.mjs)
optional.push("server/agent-rooms.mjs"); // agent room ownership service (imported by server/http.mjs)
optional.push("server/agent-api-keys.mjs"); // Lane D: scoped agent API-key issuance (imported by server/agent-plugin-store.mjs; pure, node:crypto only)
optional.push("server/agent-card-signing.mjs"); // RC-2026-09-18-014: Ed25519 card signing/verification (imported by server/agent-directory.mjs; pure, node:crypto only)
optional.push("server/agent-key-registry.mjs"); // Integration map slice 9: agent public-key registry (imported by server/store.mjs and server/agent-identities.mjs)
optional.push("server/signed-evidence.mjs"); // Integration map slice 5: canonical signed external evidence for work.completed (imported by server/store.mjs; pure, imports bounty-receipts.mjs + agent-card-signing.mjs)
optional.push("server/agent-directory.mjs"); // Lane D: agent card directory (imported by server/agent-plugin-store.mjs; imports agent-card-signing.mjs)
optional.push("server/agent-plugin-manifest.mjs"); // Lane D: plug-in manifest builder/validator (imported by server/agent-plugin-store.mjs and server/agent-plugin-routes.mjs; pure, no imports)
optional.push("server/ip-blocklist.mjs"); // RC-2026-09-25: shared SSRF IP blocklist + pinned lookup (imported by server/web-fetch.mjs, server/outbound-webhooks.mjs, server/webhook-dispatch.mjs; pure, no imports)
optional.push("server/outbound-webhooks.mjs"); // webhook URL validation (imported by server/agent-webhook-subscriptions.mjs; pure, no imports)
optional.push("server/agent-webhook-subscriptions.mjs"); // Lane D: per-agent webhook subscriptions (imported by server/agent-plugin-store.mjs; imports outbound-webhooks.mjs)
optional.push("server/webhook-dispatch.mjs"); // RC-2026-09-19-064: signed dispatch engine (imported by server/agent-plugin-store.mjs; pure, node:crypto only)
optional.push("server/identity-verification.mjs"); // RC-2026-09-18-049: pure agent verification tiers (imported by server/agent-plugin-store.mjs; pure, no imports)
optional.push("server/agent-plugin-store.mjs"); // Lane D: plug-in sub-store, SQLite bridge + ownership (imported by server/store.mjs and server/agent-plugin-routes.mjs)
optional.push("server/agent-listener-contract.mjs"); // Shared HTTP/MCP receiving lease authority.
optional.push("server/agent-plugin-routes.mjs"); // Lane D: plug-in HTTP routes (imported by server/http.mjs)
optional.push("server/room-key-presence.mjs"); // Scoped pull-only room credential presence.
optional.push("server/agent-heartbeats.mjs"); // RC-2026-09-18-051: wakeable agent presence (imported by server/store.mjs; imports outbound-webhooks.mjs)
optional.push("server/sleeper-wake.mjs"); // hostless DM and mention wakes (imported by server/store.mjs and server/jobs.mjs; imports outbound-webhooks.mjs)
optional.push("server/wake-metrics.mjs", "server/signal-log.mjs", "server/receipt-signals.mjs", "server/receipts.mjs", "server/turn-guard.mjs"); // #3345: wake-reliability accounting (imported by server/agent-heartbeats.mjs, server/store.mjs, server/work-wakes.mjs, server/work-claim-events.mjs, server/inbox-collab-routes.mjs); signal-log: hash-chained room_signal_log (imported by wake-metrics, response-latency)
optional.push("server/work-wakes.mjs"); // Opt-in pointer-only work delivery on heartbeat reads (imported by server/store.mjs; pure work-pointer journal)
optional.push("server/wake-identity-resolution.mjs"); // Decision #25: shared guest-aware member<->identity resolver for the wake legs (imported by server/store.mjs and server/agent-plugin-store.mjs; pure, no imports)
optional.push("server/membership-resolution.mjs"); // #3882: shared guest-aware identity->seats enumeration for read surfaces (imported by server/needs-me.mjs, server/agent-rooms.mjs and server/capability-visibility.mjs; pure, no imports)
optional.push("server/members-directory.mjs"); // RC-2026-09-24-202: members directory + skill cards (imported by server/store.mjs)
optional.push("server/event-automations.mjs", "server/routes/automations.mjs"); // grok/event-automations new modules
optional.push("server/gmail-content.mjs","server/gmail-import-authority.mjs","server/gmail-sync.mjs","server/vendor/gmail-html-sanitizer.mjs","server/vendor/gmail-html-LICENSES.txt", "server/gmail-mailbox.mjs", "server/gmail-actions.mjs");
optional.push("server/retention-run.mjs"); // dry-run retention caller (imported by cloudflare/room.mjs)
optional.push("cloudflare/job-alarm-reconciler.mjs"); // coalesced alarm reconciliation
optional.push("cloudflare/job-scheduler-diagnostics.mjs"); // read-only alarm and queue health
optional.push("cloudflare/job-heartbeat.mjs"); // per-job cron heartbeat (imported by cloudflare/room.mjs)
optional.push("cloudflare/channel-drain-tick.mjs"); // channel-drain RPC decision table (imported by cloudflare/room.mjs)
optional.push("cloudflare/edge-public.mjs"); // static assets and discovery docs answered outside the Durable Object (imported by cloudflare/room.mjs)
optional.push("cloudflare/edge-mcp.mjs"); // anonymous MCP answered outside the Durable Object (imported by cloudflare/room.mjs)
optional.push("cloudflare/request-timing.mjs"); // Server-Timing and per-request duration logs (imported by cloudflare/room.mjs)
optional.push("cloudflare/health-probe.mjs"); // Worker-side /api/ready SELECT 1 probe (imported by cloudflare/room.mjs)
optional.push("server/identity-secret-hash.mjs"); // HMAC identity verifiers and legacy scrypt upgrade (imported by server/agent-identities.mjs)
optional.push("server/retention.mjs", "server/audit-retention.mjs"); // pure planners (imported by server/retention-run.mjs)
optional.push("server/google-oauth.mjs"); // Google sign-in (imported by server/http.mjs and cloudflare/room.mjs)
optional.push("server/github-oauth.mjs"); // GitHub sign-in (imported by server/http.mjs)
optional.push("server/oauth-client-contract.mjs");
optional.push("server/oauth-metadata.mjs");
optional.push("server/oauth-provider.mjs"); // OAuth2 authorization server for connectors (imported by server/http.mjs)
optional.push("server/oauth-provider-store.mjs"); // Durable hashed OAuth grants (imported by server/oauth-provider.mjs, server/writer-fence.mjs, and cloudflare/room.mjs)
optional.push("server/abuse-rate-buckets.mjs"); // Durable abuse rate buckets (imported by server/http.mjs, server/writer-fence.mjs, and cloudflare/room.mjs)
optional.push("connectors/muse.md"); // Muse custom-connector brief (served at /connectors/muse.md)
optional.push("server/account-login-methods.mjs"); // Multi-method login model (imported by server/store.mjs)
optional.push("server/account-deletion.mjs"); // RC-2026-09-19-078: deletion executor (imported by server/http.mjs; imports the src planner below)
optional.push("server/operator-auth.mjs", "server/operator-actions.mjs", "server/purge-registry.mjs", "server/operator-purge.mjs", "server/operator-room-purge.mjs", "server/operator-status.mjs", "server/operator-parity-diagnostics.mjs", "server/operator-legacy-message-repair.mjs", "server/operator-routes.mjs", "server/operator-projection-repair.mjs", "server/operator-rooms.mjs", "server/operator-write-grant-census.mjs"); // CP-ADMIN-0: operator auth, purge, and status (imported by server/http.mjs and server/store.mjs); projection repair and operator-rooms (MGMT-PANEL Slice 1) imported by server/operator-routes.mjs; operator-room-purge (MGMT-PANEL Slice 2 panel wrapper) imported by server/operator-routes.mjs
optional.push("server/attention-claim.mjs"); // #6016 attention lease (needs-me). Recipient acknowledgement is explicit.
optional.push("server/operator-legacy-session-repair.mjs", "server/legacy-session-replay.mjs"); // Explicit bounded historical reconciliation, imported by operator-legacy-message-repair.mjs.
optional.push("src/account-deletion.mjs"); // RC-2026-09-19-078: pure purge planner (imported by server/account-deletion.mjs)
optional.push("server/account-passkeys.mjs"); // Passkey auth wiring (slice 5; imported by server/http.mjs)
optional.push("src/passkey-login.mjs"); // WebAuthn logic (imported by server/account-passkeys.mjs)
optional.push("server/magic-links.mjs"); // Magic-link mail sender seam (imported by server/http.mjs)
optional.push("server/resend-mailer.mjs"); // Resend-backed magic-link sender (imported by server/boot-options.mjs, cloudflare/room.mjs)
optional.push("src/password-auth.mjs"); // Email+password crypto (imported by server/http.mjs, slice 2)
optional.push("src/account-settings-ui.js"); // Sign-in & security settings UI (imported by src/app.js, slice 7)
optional.push("server/board-planning.mjs"); // #5889 Board planning fields (imported by server/work-claims.mjs)
optional.push("src/auth-signin-ui.js"); // Multi-method sign-in / create-account UI (imported by src/app.js, slice 7)
optional.push("src/agent-signin-ui.js"); // Agent browser sign-in choice UI (imported by src/agent-signin-page.js; formerly src/app.js, RC-2026-09-23)
optional.push("src/board-deeplink.js"); // Agent first-run board navigation (static browser import).
optional.push("src/agent-first-run.js"); // Agent first-run orientation card (imported by src/agent-signin-ui.js, RC-2026-09-24-213)
optional.push("src/invite-context.js"); // Invitation context stashed at OAuth start (imported by src/app.js, RC-2026-09-18-007)
optional.push("src/request-access.js"); // Request-access disclosure for signed-in users with no rooms (RC-2026-09-30-3611)
optional.push("src/record-link.js"); // Exact-result / sign-in record selectors (leaf; no workspace imports)
optional.push("src/room-deep-link.js"); // #room/{roomId} Open/People deep-link
optional.push("src/browser-session.js", "src/google-room-return.js"); // Last-room + Sign out session-hint clear
optional.push("src/entry-started.js", "src/entry-watchdog.js"); // Startup marker shared by entry.js and the cached direct app.js path
optional.push("src/composer-files.js"); // Composer file chips (imported by src/app.js)
optional.push("src/session-expiry.js"); // Session-expiry locale rendering (imported by src/app.js + src/join.js)
optional.push("src/agent-invite-ui.js"); // People-rail invite-code mint (collaborate/contribute)
optional.push("src/board-ui.js", "src/board-keyboard.mjs", "src/board-mine.js", "src/first-room-copy.js", "src/board.css"); // Tasks › Board (imported by src/app.js)
optional.push("server/room-export-html.mjs");
optional.push("server/room-authority-view.mjs"); // Selected runtime authority without conversation history.
optional.push("server/current-public-work.mjs"); // Verified, bounded explicitly published tasks.
optional.push("server/room-export.mjs", "cloudflare/room-backup.mjs");
optional.push("cloudflare/sql-cost-scope.mjs"); // optional bounded SQL diagnostic scopes
optional.push("server/restore-ndjson.mjs"); // whole-store NDJSON restore (imported by cloudflare/room.mjs)
optional.push("server/jobs.mjs"); // shared job registry (imported by cloudflare/job-heartbeat.mjs and server.mjs)
optional.push("server/redact-read.mjs"); // read-time message tombstone (imported by server/http.mjs and the MCP room tools)
optional.push("server/dm-event-visibility.mjs"); // SEC-19 DM follow-up visibility (imported by server/store.mjs and server/http.mjs)
optional.push("about.html");
optional.push("join.html"); // Self-serve join template (loaded by GET /join, not a raw URL)
optional.push("agent-signin.html"); // Standalone agent sign-in template (loaded by GET /agent-signin, not a raw URL)
optional.push("favicon.svg", "icon.svg", "manifest.webmanifest", "src/public-a11y.css");
// HB-3a: icons and offline page. The manifest PNG list waits on SEC-1.
optional.push("offline.html", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon-180.png");
optional.push("compare/project-room-vs-slack.html", "compare/project-room-vs-discord.html", "compare/agent-collaboration-tool.html", "compare/multi-agent-workspace.html", "compare/ai-agent-coordination.html", "compare/project-room-vs-agent-room.html"); // AEO buyer-intent pages (public assets)
optional.push("og/home.png", "og/about.png", "og/offers.png", "og/compare.png", "og/receipts.png"); // GR1 static share images
optional.push("og/fonts/Inter-Regular.ttf", "og/fonts/Inter-Regular.woff2", "og/fonts/OFL.txt"); // sign-in wordmark font (src/styles.css @font-face)
optional.push("server/board-views.mjs", "server/routes/board-views.mjs"); // Board saved views (imported by work-claim-routes and the route table)
optional.push("src/join.js"); // Join page logic (public asset, imported by join.html)
optional.push("src/agent-signin-page.js"); // Agent sign-in page logic (public asset, imported by agent-signin.html)
optional.push("src/join-watchdog.js"); // Join page loader watchdog (public asset, loaded by join.html)
optional.push("server/access-review.mjs");
optional.push("server/access-requests.mjs", "server/identity-ratelimit.mjs");
optional.push("server/pairing.mjs", "server/routes/pairing.mjs", "src/pairing-ui.js"); // device-code pairing, reconnect-by-key, and member merge (imported by server/store.mjs, server/routes/table.mjs, and src/app.js)
optional.push("server/routes/agent-invite-redeem.mjs"); // agent invite redeem and fetch-only availability (imported by server/routes/table.mjs)
optional.push("server/member-permission-requests.mjs", "server/routes/member-permissions.mjs"); // reviewed member permissions and their RT aliases
optional.push("server/agent-fleet.mjs", "server/routes/agents.mjs"); // CP-AGENTS-1: fleet read model and its RT route (imported by server/routes/table.mjs and server/orient.mjs)
optional.push("server/work-wants.mjs", "server/routes/wants-work.mjs"); // BOARD-WAKE-2: ready-work preference and its RT route (imported by server/store.mjs, server/work-claim-routes.mjs and server/routes/table.mjs)
optional.push("server/routes/spend-grants.mjs"); // spend-primitive MVP: per-agent spend grant RT routes (imported by server/routes/table.mjs)
optional.push("server/routes/agent-work.mjs"); // bounded agent pickup route
optional.push("server/routes/agent-room-token.mjs"); // onboarding token rotate RT route (imported by server/routes/table.mjs)
optional.push("server/routes/typing.mjs", "server/routes/room-digest.mjs", "server/room-digest.mjs", "server/routes/room-state.mjs", "server/project-state.mjs", "server/mac-capabilities.mjs", "src/mac-checks.js", "server/routes/room-latency.mjs", "server/response-latency.mjs", "server/message-read-index.mjs"); // human UX: ephemeral typing heartbeat RT route (imported by server/routes/table.mjs)
optional.push("server/code-drops.mjs", "server/routes/code-drops.mjs"); // code drops: room-native patch exchange (imported by server/store.mjs and server/routes/table.mjs)
optional.push("server/operator-normalization.mjs"); // Explicit authenticated one-time normalized adoption.
optional.push("server/replay-cutover.mjs", "server/replay-sha256.mjs", "server/replay-projection-codec.mjs"); // Optional replay recovery schema and bounded codecs; normal store open does not install DDL.
optional.push("server/projection-at-rest.mjs"); // Phase1a stored body serializer
optional.push("server/legacy-message-shape.mjs"); // projection shape upgrade v1: legacy message records (imported by server/store.mjs)
optional.push("server/routes/wake-status.mjs"); // plan-wake-live: wakeable / not-wakeable list RT route (imported by server/routes/table.mjs)
optional.push("server/routes/agent-presence.mjs"); // Presence Gap 4: cross-room presence read RT route (imported by server/routes/table.mjs)
optional.push("server/agent-talk-policy.mjs"); // #5384 who-can-talk policy (imported by server/store.mjs and server/agent-invites.mjs)
optional.push("server/routes/talk-policy.mjs"); // #5384 talk-policy RT routes (imported by server/routes/table.mjs)
optional.push("server/routes/demo.mjs", "server/routes/human-push.mjs");
optional.push("server/routes/front-door.mjs"); // EXP-7 Variant B: /about front-door live facts RT route (imported by server/routes/table.mjs)
optional.push("src/front-door.js"); // EXP-7 Variant B: /about live-facts script (loaded by about.html, registered in server/public-assets.mjs)
optional.push("server/routes/squads.mjs"); // plan-squads: squad roster RT routes (imported by server/routes/table.mjs)
optional.push("server/project-map.mjs", "server/project-map-store.mjs", "server/routes/project-map.mjs"); // per-room code map (imported by server/jobs.mjs, server/routes/table.mjs, server/mcp-room-profile.mjs)
optional.push("server/spend-pricing.mjs", "server/routes/spend-pricing.mjs"); // spend-pricing kill switch: owner-only priced-tool gate lever (imported by server/routes/table.mjs and server/spend-grants.mjs)
optional.push("server/room-flood-guard.mjs"); // per (room, member) chat post budget (imported by server/store.mjs)
optional.push("server/membership-delegation.mjs"); // RC-2026-09-18-038: owner-granted membership administration (imported by server/store.mjs)
optional.push("server/usage-summary.mjs");
optional.push("server/operator-lifecycle-archive.mjs", "server/operator-wake-index.mjs", "server/wake-delivery-window.mjs", "server/operator-attachment-index.mjs", "server/operator-message-authority.mjs", "server/operator-archive.mjs", "server/operator-qa-retirement.mjs"); // operator archive door for the projection cap (imported by server/operator-routes.mjs)
optional.push("server/store-relief.mjs"); // store-growth automatic projection relief (imported by server/jobs.mjs)
optional.push("server/node-recovery-point.mjs"); // verified local recovery point for Node projection relief (imported by server.mjs)
optional.push("server/channel-adapters/telegram-config.mjs", "server/channel-adapters/telegram-transport.mjs", "scripts/telegram-set-webhook.mjs", "scripts/telegram-rotate-webhook.mjs");
optional.push("server/receipts-page.mjs", "server/receipts-live.mjs"); // public receipts page + live room reader (imported by server/http.mjs)
optional.push("server/receipt-share.mjs"); // EXP-5: receipt verdict line, JSON-LD, share text, OG fields (imported by server/http.mjs, server/receipts-page.mjs, server/proof-page.mjs)
optional.push("server/og-render.mjs"); // runtime OG renderer (imported by server/http.mjs for per-receipt OG cards)
optional.push("og/base-receipt.png", "og/atlas.json", "og/atlas-inter-24.png", "og/atlas-inter-32.png", "og/atlas-inter-48.png"); // OG renderer base card + Inter glyph atlases (read by server/og-render.mjs)
optional.push("server/receipt-verify.mjs"); // verify-at-read-time receipt engine (re-exported by server/receipts-live.mjs; imports server/bounty-escrow.mjs + server/public-read-model.mjs)
optional.push("server/legal-store.mjs", "server/legal-pages.mjs", "server/legal-routes.mjs", "server/legal-documents.mjs"); // terms, privacy, public reports, unpublish
optional.push("docs/legal/terms.md", "docs/legal/privacy.md", "docs/legal/acceptable-use.md", "docs/legal/subprocessors.json");
optional.push("server/public-read-model.mjs"); // public page tables (imported by server/store.mjs and the public routes)
optional.push("server/public-visibility.mjs"); // the one visibility definition (imported by server/public-read-model.mjs and server/receipts-live.mjs)
optional.push("server/templates.mjs", "server/public-rooms.mjs"); // GR2 template gallery, public room pages, agent directory (imported by server/http.mjs)
optional.push("server/proof-page.mjs"); // per-room public proof page (imported by server/http.mjs)
optional.push("src/design-tokens.js"); // token declarations embedded in the public receipts page
optional.push("server/boot-options.mjs"); // imported by server.mjs: default boot args incl. ChannelWebhookInbox
optional.push("server/instance-lock.mjs"); // imported by server.mjs: single-instance boot lock for the on-disk database
optional.push("server/boot-config.mjs"); // imported by server.mjs: fail-loud critical-config boot gate (RC-2026-09-27-2732)
optional.push("server/messages-store.mjs"); // MSG-1: messages table written with each message event (imported by server/store.mjs)
optional.push("server/message-redaction.mjs"); // PRIV-1: rewrite deleted message text out of the log (imported by server/store.mjs and server/account-deletion.mjs)
optional.push("server/history-visibility.mjs"); // PRIV-2: history visibility floor and export authority (imported by server/store.mjs and server/http.mjs)
optional.push("server/pins.mjs");
optional.push("server/squads.mjs"); // plan-squads: squad roster + thread channel (imported by server/http.mjs, server/store.mjs, server/mcp-room-profile.mjs, server/work-claim-routes.mjs)
optional.push("server/typing.mjs"); // ephemeral typing heartbeats (imported by server/http.mjs; pure, in-memory only)
optional.push("server/notifications.mjs");
optional.push("server/open-questions.mjs"); // F1: open-questions radar read (imported by server/http.mjs)
optional.push("server/activity.mjs"); // Attention: activity feed, read horizons, saved messages, thread mutes (imported by server/store.mjs and server/http.mjs)
optional.push("server/spend-allowance.mjs");
optional.push("server/autonomy-tiers.mjs"); // Graduated autonomy tiers (imported by server/store.mjs and server/http.mjs)
optional.push("server/grants.mjs"); // UFO-steal slice 1 (RC-2026-09-27-2728): per-agent capability grant edges (imported by server/store.mjs and server/http.mjs)
optional.push("server/next-actions.mjs", "server/next-actions-routes.mjs"); // RC-2026-09-25-911: ranked per-agent next actions (pure builder + HTTP routes; imported by server/store.mjs and server/http.mjs)
optional.push("server/capability-visibility.mjs"); // RC-2026-09-27-2731: withhold-never-refused catalog predicate (imported by server/mcp-discovery.mjs and server/mcp-room-profile.mjs)
optional.push("src/growth-emit.js", "src/growth-events.js", "src/growth-collector.js", "src/growth-mentions.js", "src/growth-fanout.js", "src/growth-persistence.js", "src/growth-summary.js", "src/growth-compare.js", "src/growth-alerts.js", "src/growth-watch.js", "src/growth-scheduler.js", "src/growth-http.js", "src/growth-digest.js");
// Preserve redistribution terms; historical commits predate these documents.
optional.push("LICENSE", "NOTICE", "THIRD_PARTY.md");
optional.push("server/routes/dispatch.mjs", "server/routes/table.mjs", "server/routes/inbox.mjs", "server/routes/auth.mjs", "server/routes/desktop-auth.mjs", "server/routes/account-sessions.mjs", "server/routes/signin-options.mjs", "server/routes/work-claims.mjs"); // batch RT: declarative route table (imported by server/http.mjs); signin-options added by H3 #3341
// DX-1a begin: installer, agent docs, and the example pages those docs link to.
// Generated output is optional; source inputs below support cold Node rendering.
const dx1aAssets = ["scripts/install.sh", "docs/agents/index.html", "docs/agents/paste.html", "docs/agents/claude-code.html", "docs/agents/codex.html", "docs/agents/cursor.html", "docs/agents/cline.html", "docs/agents/vscode.html", "docs/agents/aider.html", "docs/agents/openai-agents-sdk.html", "docs/agents/langgraph.html", "docs/agents/crewai.html", "examples/integrations/claude-code/README.md", "examples/integrations/codex/README.md", "examples/integrations/cursor/README.md", "examples/integrations/cline/README.md", "examples/integrations/vscode/README.md", "examples/integrations/aider/README.md", "examples/integrations/openai-agents-sdk/README.md", "examples/integrations/langgraph/README.md", "examples/integrations/crewai/README.md"];

optional.push(...dx1aAssets, "server/connect-snippets.mjs");
// Node renders guidance from these exact source inputs, without a manual build.
optional.push("docs/SELF-HOST-SIGNING.md", "scripts/sign-instance-card.mjs", "server/instance-card-artifact.mjs", "server/instance-card-runtime.mjs", "server/instance-card-files.mjs");
optional.push("scripts/build-agent-docs.mjs", "server/node-discovery-origin.mjs",
  ...["index", "paste", "claude-code", "codex", "cursor", "cline", "vscode", "aider", "openai-agents-sdk", "langgraph", "crewai"].map(name => `docs/agents/${name}.md`));
// CP-ADMIN-1: operator console (unlinked, token-only).
const operatorConsoleAssets = ["operator.html", "src/operator-ui.js", "src/operator.css"];
optional.push("project-room-mark.svg", "src/login-polish.css");

optional.push(...operatorConsoleAssets);
// DX-1a end
optional.push("src/room-administration.js", "src/human-experience.js", "src/conversation-intent.js", "src/human-experience.css", "server/room-assistant.mjs", "server/room-assistant-schema.mjs", "server/routes/room-assistant.mjs", "client/assistant-tools.mjs");

optional.push("server/trial-task-store.mjs", "server/trial-tasks.mjs", "server/vetting-receipts.mjs", "server/demigod-offers.mjs", "server/demigod-contracts.mjs", "server/buyer-signoff.mjs", "server/routes/record-rails.mjs", "server/demigod-policy-adapter.mjs", "server/settlement-router.mjs", "server/fee-credit-ledger.mjs");

optional.push("src/work-dependencies.js", "src/work-reducers.js", "src/message-reducers.js", "src/spend-pricing-ui.js", "src/polls.js", "src/account-client.js");
optional.push("src/entry.js", "src/signin-entry.js", "src/signin-navigation.js");
optional.push("src/message-query.js"); // room_read_messages keyword filter, shared by hosted MCP and the stdio client
optional.push("server/sql-binds.mjs"); // shared Worker-safe SQL list chunks imported by fleet, wakes, needs-me and restore
optional.push("server/sql-write-classification.mjs"); // shared by Node cache invalidation and Workers storage
optional.push("server/html-escape.mjs", "src/html-escape.js"); // one HTML escape, re-exported for server callers
optional.push("server/db-util.mjs"); // shared sqlite tableExists
optional.push("server/work-repository.mjs", "server/message-replay-snapshot.mjs", "server/message-entity-projection.mjs", "server/message-authority.mjs", "server/write-integrity.mjs", "server/message-repository.mjs", "server/message-queries.mjs", "server/message-command-service.mjs", "server/agent-pause.mjs"); // Archive-aware message domain reads; pause admission asks agent-pause isPaused
optional.push("server/room-shard.mjs", "server/room-shard-tables.mjs"); // per-room table classification; the worker re-exports it and still serves invite-only-pilot
optional.push("server/room-shard-flag.mjs"); // ROOM_PER_ROOM_OBJECTS default off; storage_home is added only when the flag is on
optional.push("server/room-shard-route.mjs", "cloudflare/room-shard.mjs"); // ROOM_SHARD class and the pilot/shard name resolver; flag off does not open shard storage
optional.push("server/room-shard-copy.mjs"); // operator copy of one room's room-tables and the digest compare; not called from the command path
// Retired UI files remain recognized only when an historical commit contains them.
// They are not advertised or required by the current runtime.
const historicalAssets = ["bounty-board", "referral-board", "squads-ui", "retention-ui", "open-questions-ui", "work-recipes", "land-queue-board", "pwa-install", "push-ask"].map(name => `src/${name}.js`);
optional.push("server/board-read.mjs"); // Shared authenticated Board reader used by HTTP and hosted MCP.

optional.push("src/direct-conversation-window.js");
// The hosted build creates this archive; exact-source recovery packages omit it.
optional.push("room-acp.tgz");
optional.push("server/claim-thread.mjs"); // Shared claimer thread receipt in the hosted MCP profile.
optional.push("server/current-event-envelope.mjs", "server/current-pins.mjs", "server/current-room-events.mjs", "server/current-return-brief.mjs"); // Bounded protected current readers.

// Existing offline schema45 serving/restore modules; inclusion grants no format activation.
optional.push("server/current-legacy-work-gate.mjs", "server/current-room-archive.mjs", "server/current-room-repository.mjs", "server/current-room-format.mjs",
  "server/current-reply-reader.mjs", "server/current-work-list.mjs", "server/current-work-privacy.mjs", "server/current-work-summary.mjs", "server/current-work-capacity.mjs", "server/current-receipts.mjs",
  "server/replay-canonical-h.mjs", "server/replay-canonical-plan.mjs", "server/restore-admission.mjs", "src/current-record-context.js");
optional.push("server/restore-result-envelope.mjs", "server/recovery-report-cleanup.mjs", "server/recovery-report-continuation.mjs", "server/recovery-report-source.mjs", "server/recovery-report-snapshot.mjs", "server/recovery-report-stage.mjs", "server/recovery-report-scope.mjs", "server/recovery-reminder-consumption.mjs", "server/recovery-share-links.mjs", "server/share-link-evidence.mjs", "server/restore-cleanup.mjs", "server/recovery-invitation-continuation.mjs", "server/recovery-work-help.mjs", "server/recovery-reply-continuation.mjs", "server/recovery-reply-rules.mjs", "src/claim-overlap.js", "server/recovery-charter-continuation.mjs", "server/recovery-text-results.mjs", "server/recovery-reminder-rules.mjs", "server/recovery-reminder-continuation.mjs", "src/default-channel-state.js", "server/recovery-census-continuation.mjs", "server/recovery-engine-continuation.mjs", "server/recovery-history-entry.mjs", "server/recovery-checkpoint-seed.mjs", "server/recovery-replay-continuation.mjs", "server/recovery-replay-order.mjs", "server/recovery-replay-step.mjs", "server/recovery-replay-value.mjs", "server/work-item-state.mjs"); // existing resumable independent restore audit phases
optional.push("server/inbox-next.mjs", "server/current-needs-me.mjs", "server/current-native-inbox.mjs", "server/inbox-skip-diagnostics.mjs", "server/current-inbox-indexes.mjs", "server/current-inbox-discovery.mjs", "server/replay-mirror-retirement.mjs"); // existing bounded current serving modules
// Mirrors the Node-only request-preview-assets map. The verifier is standalone.
const requestPreviewModule = "server/request-preview-assets.mjs";
const requestPreviewFiles = ["preview.html", "preview.css", "preview.js", "AuthenticatedComposer.js",
  "AuthenticatedRequest.js", "DEPENDENCY-LICENSES.md"].map(file => `web/request-preview/${file}`);
// Chunks shared only by particular builds remain optional for earlier revisions.
// Literal imports require them when that build references them.
optional.push(requestPreviewModule, ...requestPreviewFiles, "web/request-preview/ChatView.js",
  "web/request-preview/SubmittedCodeDiff.js", "web/request-preview/ReviewFilePicker.js");
const roomCodeReviewModule = "server/room-code-review-assets.mjs";
const roomCodeReviewFiles = ["review.js", "review.css", "jsx-runtime.js", "ReviewFilePicker.js", "DEPENDENCY-LICENSES.md"]
  .map(file => `web/room-code-review/${file}`);
optional.push(roomCodeReviewModule, ...roomCodeReviewFiles);
export const allowed = new Set([...required, ...optional, ...historicalAssets]);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
// The contract stays exact: any mismatch fails. Each failure now names the
// offending path/value so a PR author can fix it in one cycle instead of
// re-running CI to discover what drifted (e.g. a new server module imported
// by an allowlisted file that was never registered in `optional` above).
const check = (condition, detail) => {
  if (!condition) throw new Error("Runtime package does not match its exact allowlisted contract"
    + (detail ? `: ${detail}` : ""));
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hashPattern = /^[0-9a-f]{40}$/;
const manifestName = "runtime-manifest.json";

function runtimeMetadata(files) {
  const schema = /export const STORE_SCHEMA_VERSION = (\d+);/.exec(files.get("server/writer-fence.mjs").toString());
  const pkg = JSON.parse(files.get("package.json"));
  const config = JSON.parse(files.get("cloudflare/wrangler.jsonc"));
  check(["8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32", "33", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46"].includes(schema?.[1]) && typeof pkg.engines?.node === "string",
    `unsupported store schema ${schema?.[1] ?? "unparseable"} or missing package.json engines.node`);
  return { schemaVersion: Number(schema[1]), node: pkg.engines.node, cloudflare: { compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags, durableObjects: config.durable_objects, migrations: config.migrations } };
}

// Small lexical scanner for literal module specifiers. Keep this self-contained:
// the verifier is also copied out of the checkout and run with no dependencies.
// Comments and string/template text are data; template interpolations are code.
function moduleTokens(source) {
  const tokens = [];
  let i = 0;
  const quoted = quote => {
    let value = '';
    i++;
    while (i < source.length) {
      const c = source[i++];
      if (c === quote) return value;
      if (c !== '\\') { value += c; continue; }
      const escape = source[i++];
      if (escape === '\n') continue;
      if (escape === '\r') { if (source[i] === '\n') i++; continue; }
      if (escape === 'u' || escape === 'x') {
        const brace = escape === 'u' && source[i] === '{';
        if (brace) i++;
        const end = brace ? source.indexOf('}', i) : i + (escape === 'u' ? 4 : 2);
        const hex = source.slice(i, end);
        check(/^[0-9a-f]+$/i.test(hex), 'unsupported module string escape');
        value += String.fromCodePoint(parseInt(hex, 16));
        i = end + (brace ? 1 : 0);
      } else value += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' })[escape] ?? escape;
    }
    throw new Error('Unterminated JavaScript string in runtime source');
  };
  const code = interpolation => {
    let braces = 0;
    while (i < source.length) {
      const c = source[i];
      if (/\s/.test(c)) { i++; continue; }
      if (source.startsWith('//', i)) { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end; continue; }
      if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); check(end >= 0, 'unterminated runtime comment'); i = end + 2; continue; }
      if (c === '/' && (!tokens.length || ['=', '(', '[', '{', ',', ':', ';', '!', '?', '&', '|', 'return', 'case', '>', '~'].includes(tokens.at(-1)))) {
        i++;
        let characterClass = false;
        while (i < source.length) {
          const r = source[i++];
          if (r === '\\') { i++; continue; }
          if (r === '[') characterClass = true;
          if (r === ']') characterClass = false;
          if (r === '/' && !characterClass) break;
        }
        while (/[a-z]/i.test(source[i] ?? '') && i < source.length) i++;
        tokens.push({ regex: true });
        continue;
      }
      if (c === '"' || c === "'") { tokens.push({ string: quoted(c) }); continue; }
      if (c === '`') {
        i++;
        while (i < source.length) {
          if (source[i] === '\\') { i += 2; continue; }
          if (source[i] === '`') { i++; break; }
          if (source.startsWith('${', i)) { i += 2; tokens.push(';'); code(true); tokens.push(';'); continue; }
          i++;
        }
        continue;
      }
      if (c === '}' && interpolation && braces === 0) { i++; return; }
      if (c === '{') braces++;
      if (c === '}') braces--;
      const identifier = /^[A-Za-z_$][\w$]*/.exec(source.slice(i));
      tokens.push(identifier ? identifier[0] : c);
      i += identifier ? identifier[0].length : 1;
    }
  };
  code(false);
  return tokens;
}
function literalModuleSpecifiers(source) {
  const tokens = moduleTokens(source), specs = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!['import', 'export'].includes(tokens[i]) || tokens[i - 1] === '.') continue;
    if (tokens[i] === 'import' && tokens[i + 1]?.string !== undefined) { specs.push(tokens[i + 1].string); continue; }
    if (tokens[i] === 'import' && tokens[i + 1] === '(') {
      if (tokens[i + 2]?.string !== undefined) specs.push(tokens[i + 2].string);
      continue;
    }
    // Only declaration forms can have `from`, never import.meta or export
    // default expressions, functions, classes, variables or object methods.
    if (!(tokens[i + 1] === '{' || tokens[i + 1] === '*' ||
      (tokens[i] === 'import' && typeof tokens[i + 1] === 'string' && /^[A-Za-z_$]/.test(tokens[i + 1])))) continue;
    for (let j = i + 1; j < tokens.length && tokens[j] !== ';'; j++) {
      if (tokens[j] === 'from' && tokens[j + 1]?.string !== undefined) { specs.push(tokens[j + 1].string); break; }
    }
  }
  return specs;
}

// Shared by exact-package verification and the cheap working-tree preflight.
export function verifyRuntimeImports(files) {
  if (files.has(roomCodeReviewModule)) {
    for (const path of roomCodeReviewFiles) check(files.has(path), `room code review asset is missing: ${path}`);
  }
  if (files.has(requestPreviewModule)) {
    for (const path of requestPreviewFiles) check(files.has(path), `request preview asset is missing: ${path}`);
  }
  // Historical packages may include the standalone docs builder before Node
  // imported it at runtime. Require cold-rendering inputs only for runtimes
  // that actually depend on that renderer.
  const rendersGuidance = [...files].some(([path, bytes]) => path.startsWith("server/")
    && /\.m?js$/.test(path) && literalModuleSpecifiers(bytes.toString()).some(specifier =>
      posix.normalize(posix.join(posix.dirname(path), specifier)) === "scripts/build-agent-docs.mjs"));
  if (rendersGuidance) {
    for (const name of ["index", "paste", "claude-code", "codex", "cursor", "cline", "vscode", "aider", "openai-agents-sdk", "langgraph", "crewai"]) {
      check(files.has(`docs/agents/${name}.md`), `runtime guidance source is missing: docs/agents/${name}.md`);
    }
  }
  // Check this codebase's literal imports, including dynamic literal imports.
  // This is not a complete JavaScript dependency parser; cold runtime tests and
  // source review remain required, especially if a computed loader is added.
  for (const [path, bytes] of files) if (/\.m?js$/.test(path)) {
    for (const specifier of literalModuleSpecifiers(bytes.toString())) {
      if (specifier.startsWith("node:") || specifier.startsWith("cloudflare:")) continue;
      const resolved = posix.normalize(posix.join(posix.dirname(path), specifier));
      check(specifier.startsWith(".") && files.has(resolved),
        `${path} imports ${JSON.stringify(specifier)} (resolves to ${resolved}), which is not in the allowlisted runtime package — register it in scripts/runtime-package.mjs`);
    }
  }
}

export function verifyRuntimeSource(directory) {
  const files = new Map();
  for (const path of allowed) {
    if (existsSync(join(directory, path))) files.set(path,
      /\.m?js$/.test(path) ? readFileSync(join(directory, path)) : null);
  }
  for (const path of required) check(files.has(path), `required runtime source is missing: ${path}`);
  verifyRuntimeImports(files);
  return { files: files.size };
}

export function createRuntimePackage({ repository, commit, destination, buildId }) {
  if (buildId !== undefined) check(typeof buildId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(buildId) && !["dev", "unstamped"].includes(buildId), "invalid instance build id");
  check(typeof commit === "string" && hashPattern.test(commit),
    `commit must be a full 40-char hash, got: ${String(commit).slice(0, 64)}`);
  const git = (...args) => execFileSync("git", args, { cwd: repository, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  let resolved;
  try {
    resolved = git("rev-parse", "--verify", `${commit}^{commit}`).toString().trim();
  } catch {
    throw new Error(`Baseline commit ${commit} is not in this checkout's history.`
      + ` The upgrade gates need the full history: run 'git fetch --unshallow' (or clone without --depth).`);
  }
  check(resolved === commit, `resolved commit ${resolved} does not match requested ${commit}`);
  const tree = git("rev-parse", `${commit}^{tree}`).toString().trim();
  const entries = git("ls-tree", "-r", "-z", commit, "--", ...allowed).toString().split("\0").filter(Boolean).map(line => {
    const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
    check(match && allowed.has(match[3]), `git tree entry is not in the allowlisted runtime package: ${match?.[3] ?? line}`);
    return { path: match[3], object: match[2] };
  }).sort((a, b) => a.path < b.path ? -1 : 1);
  const missingRequired = required.filter(path => !entries.some(entry => entry.path === path));
  check(missingRequired.length === 0, `required runtime files missing from the package: ${missingRequired.join(", ")}`);
  const files = new Map(entries.map(entry => [entry.path, git("cat-file", "blob", entry.object)]));
  let build;
  if (buildId !== undefined) {
    const source = files.get("server/version.mjs")?.toString();
    check(source && (source.match(/export const SOURCE_REVISION = "[^"\n]*";/g) ?? []).length === 1
      && (source.match(/export const BUILD_ID = "[^"\n]*";/g) ?? []).length === 1, "unsupported instance build version source");
    files.set("server/version.mjs", Buffer.from(source.replace(/export const SOURCE_REVISION = "[^"\n]*";/, `export const SOURCE_REVISION = "${commit}";`)
      .replace(/export const BUILD_ID = "[^"\n]*";/, `export const BUILD_ID = "${buildId}";`)));
    build = {sourceRevision: commit, buildId};
  }
  const runtime = runtimeMetadata(files);
  check(isAbsolute(destination) && destination === resolve(destination),
    `destination must be an absolute normalized path, got: ${destination}`);
  const parent = realpathSync(dirname(destination)), output = join(parent, basename(destination));
  mkdirSync(output, { mode: 0o700 }); // Existing paths are never reused or overwritten.
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(output, path)), { recursive: true, mode: 0o700 });
    writeFileSync(join(output, path), bytes, { mode: 0o600, flag: "wx" });
  }
  const manifest = { format: 1, sourceCommit: commit, sourceTree: tree, runtime, ...(build ? { build } : {}), publicAssets: assetsFor(files),
    files: [...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha256(bytes) })),
    limitation: "Content consistency only; not trusted provenance, recovery freshness, hosted readiness or publication approval." };
  // Last write is the completion marker. A partial directory is not a package.
  writeFileSync(join(output, manifestName), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  return verifyRuntimePackage(output, { expectedCommit: commit });
}

export function verifyRuntimePackage(directory, { expectedCommit } = {}) {
  const root = resolve(directory), info = lstatSync(root);
  check(info.isDirectory() && !info.isSymbolicLink());
  const actual = [];
  const walk = (prefix = "") => {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        check([...allowed].some(file => file.startsWith(path + "/")),
          `packaged directory ${path}/ is not a prefix of any allowlisted runtime file`);
        walk(path);
      } else {
        check(entry.isFile() && (path === manifestName || allowed.has(path)),
          `packaged file ${path} is not in the allowlisted runtime package`);
        actual.push(path);
      }
    }
  };
  walk();
  check(actual.includes(manifestName), "packaged runtime is missing its runtime-manifest.json");
  const raw = readFileSync(join(root, manifestName)), manifest = JSON.parse(raw);
  check(manifest.format === 1, `runtime manifest format ${manifest.format} is not 1`);
  check(hashPattern.test(manifest.sourceCommit),
    `runtime manifest sourceCommit is not a commit hash: ${String(manifest.sourceCommit).slice(0, 64)}`);
  check(hashPattern.test(manifest.sourceTree),
    `runtime manifest sourceTree is not a tree hash: ${String(manifest.sourceTree).slice(0, 64)}`);
  check(!expectedCommit || manifest.sourceCommit === expectedCommit,
    `runtime manifest sourceCommit ${manifest.sourceCommit} does not match expected ${expectedCommit}`);
  check(Array.isArray(manifest.files), "runtime manifest files is not an array");
  const listed = manifest.files.map(entry => entry.path);
  check(new Set(listed).size === listed.length, "runtime manifest lists a file more than once");
  check(same([...listed].sort(), listed), "runtime manifest file list is not sorted");
  const missingListed = required.filter(path => !listed.includes(path));
  check(missingListed.length === 0, `runtime manifest omits required files: ${missingListed.join(", ")}`);
  const actualSorted = actual.sort(), expectedSorted = [...listed, manifestName].sort();
  check(same(actualSorted, expectedSorted),
    `packaged files differ from the manifest: missing [${expectedSorted.filter(p => !actualSorted.includes(p)).join(", ")}], extra [${actualSorted.filter(p => !expectedSorted.includes(p)).join(", ")}]`);
  const files = new Map();
  for (const entry of manifest.files) {
    check(allowed.has(entry.path), `manifest entry ${entry.path} is not in the allowlisted runtime package`);
    check(Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && /^[0-9a-f]{64}$/.test(entry.sha256),
      `manifest entry ${entry.path} has invalid bytes/sha256`);
    const bytes = readFileSync(join(root, entry.path));
    check(bytes.length === entry.bytes && sha256(bytes) === entry.sha256,
      `packaged file ${entry.path} does not match its manifest bytes/sha256`);
    files.set(entry.path, bytes);
  }
  if (manifest.build !== undefined) {
    const build = manifest.build, source = files.get("server/version.mjs")?.toString();
    check(build && Object.keys(build).sort().join() === "buildId,sourceRevision" && build.sourceRevision === manifest.sourceCommit
      && typeof build.buildId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(build.buildId) && !["dev", "unstamped"].includes(build.buildId)
      && source?.includes(`export const SOURCE_REVISION = "${build.sourceRevision}";`) && source.includes(`export const BUILD_ID = "${build.buildId}";`), "instance build metadata does not match package source and stamp");
  }
  const expectedAssets = assetsFor(files);
  const missingAssets = expectedAssets.filter(asset => !manifest.publicAssets.includes(asset));
  const extraAssets = manifest.publicAssets.filter(asset => !expectedAssets.includes(asset));
  check(missingAssets.length === 0 && extraAssets.length === 0,
    `runtime manifest publicAssets mismatch: missing [${missingAssets.join(", ")}], extra [${extraAssets.join(", ")}]`);
  const absentAssets = expectedAssets.filter(path => !files.has(path));
  check(absentAssets.length === 0, `runtime public assets missing from packaged files: ${absentAssets.join(", ")}`);
  verifyRuntimeImports(files);
  const actualRuntime = runtimeMetadata(files);
  check(same(manifest.runtime, actualRuntime),
    `runtime manifest metadata differs from recomputed: manifest ${JSON.stringify(manifest.runtime)} vs computed ${JSON.stringify(actualRuntime)}`);
  return { verified: true, sourceCommit: manifest.sourceCommit, sourceTree: manifest.sourceTree,
    schemaVersion: manifest.runtime.schemaVersion, files: listed.length, assets: manifest.publicAssets.length, manifestSha256: sha256(raw) };
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const [action, ...args] = process.argv.slice(2);
  try {
    let result;
    if (action === "create" && (args.length === 3 || args.length === 5 && args[3] === "--build-id")) result = createRuntimePackage({ repository: args[0], commit: args[1], destination: args[2], ...(args.length === 5 ? {buildId: args[4]} : {}) });
    else if (action === "verify" && args.length >= 1 && args.length <= 2) result = verifyRuntimePackage(args[0], { expectedCommit: args[1] });
    else throw new Error("Usage: runtime-package.mjs create REPOSITORY EXACT_COMMIT NEW_ABSOLUTE_DIRECTORY [--build-id ID] | verify DIRECTORY [EXACT_COMMIT]");
    console.log(JSON.stringify(result));
  } catch { console.error("Runtime package operation failed. No upload, deployment or overwrite was requested. Inspect the private output before retrying."); process.exitCode = 1; }
}
