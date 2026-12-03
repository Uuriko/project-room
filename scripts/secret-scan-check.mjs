// Secret-scan CI gate (H005 wiring). Scans the repo tree for accidentally
// committed secrets using server/secret-scan.mjs. Fails the build on any
// finding. Pure, dependency-free; runs in the contract job via check.mjs.
//
// The config (ALLOWLIST, SKIP_FILES, ...) is exported so the PR diff gate
// (scripts/secret-scan-diff.mjs) and its tests reuse the exact same rules.
// The tree walk below only runs when this file is executed directly.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { scanText, isCodeFilePath } from "../server/secret-scan.mjs";

// Directories never scanned (vendored code, build output, local scratch).
export const SKIP_DIRS = new Set(["node_modules", ".git", "coverage", "test-results", "runlogs-tmp", "dist"]);
// File extensions worth scanning. Secrets live in text; skip binaries/images.
export const SCAN_EXT = /\.(mjs|js|cjs|json|yaml|yml|toml|md|txt|html|css|env|example|sh)$/i;
// File paths never scanned (lockfiles carry hashes, not secrets).
// Fixture/check scripts and READMEs use placeholder secrets (verified 2026-09-16).
// Pinned, reproducibly bundled sanitize-html dependencies contain HTML entity tables,
// base64 alphabets and parser messages, not credentials (build-gmail-sanitizer.mjs).
// 2026-09-30 (phase-2 gap audit L-P2-17): no blanket *-fixture.mjs / *-check.mjs
// skips — fixture and check scripts are scanned like any other source. Their
// genuinely-safe placeholder values are allowlisted explicitly below.
export const SKIP_FILES = [/server\/vendor\/gmail-html-sanitizer\.mjs$/, /package-lock\.json$/, /pnpm-lock\.yaml$/, /\.min\.js$/, /secret-scan-check\.mjs$/,
  /README\.md$/];
// Known-safe lines: the scanner's own patterns, documented examples, redacted placeholders,
// and variable assignments (not hardcoded values).
export const ALLOWLIST = [
  // The scanner's own documented patterns (server/secret-scan.mjs): match the
  // literal regex text (`AKIA[0-9A-Z]{16}` etc.) only. A looser entry here
  // would match real secret-shaped values too and silently disable the
  // aws-access-key / github-token / slack-token rules on every scanned line.
  /AKIA\[0-9A-Z\]\{16\}/, // scanner's own AWS pattern doc (server/secret-scan.mjs)
  /AKIAIOSFODNN7EXAMPLE/, // AWS's official documented example access key ID (docs.aws.amazon.com) — not a real credential (scripts/scan-secrets.mjs usage comment)
  /gh\[op\]_\[A-Za-z0-9\]\{36\}/, // scanner's own GitHub pattern doc
  /xox\[baprs\]-\[A-Za-z0-9-\]\+/, // scanner's own Slack pattern doc
  /<redacted>/i, // explicit redaction marker
  /DASHA_API_KEY=<redacted>/, // documented placeholder (scripts/dasha-bridge.mjs)
  /example\.com/, // documentation URLs
  // Variable/function/member references, not hardcoded secrets:
  // `secret = generateSecret()`, `token: getToken()`, `token: f.keys.producer`,
  // `token: f.keys[actor]`, `token = store.issueAccessKey('x', y)`, `password = foo`
  // The key side matches by identifier component (the same widening as the
  // detector's generic-secret rule) so affixed keys — my_password_value,
  // sharedToken — get the same reference suppression bare keys have always
  // had. The value side stays code-shaped: a structured operand (identifier
  // or interpolation lead; member/index/call segments, private-field and
  // optional-chained included), optionally followed by operator tails
  // (??, ||, &&, comparisons, ternary, +/-) whose operands are themselves
  // code-shaped — never a quoted literal — and then an ending: a
  // terminator, an arrow-body opening, or an unterminated call at end of
  // line (multiline arguments). There is deliberately no free-form tail:
  // a tail that can cross an operator or end at a call's closing paren
  // would let a conditional's literal branch inherit this exemption
  // (R7 defect, fixed in F1W2-T7b). A quote-led literal can never inherit
  // it either, and neither can a quoted tail operand.
  /["']?(?:[\w$-]*?(?:secret|password|passwd|pwd|token|api[_-]?key)[\w$-]*?)["']?\s*[:=]\s*(?:[a-zA-Z_$][\w$]*|\$\{[^{}"']*\})(?:\s*(?:(?:\?\.\s*|\.\s*)#?[a-zA-Z_$][\w$]*|(?:\?\.)?\[[^\]]*\]|\((?:[^()]|\([^()]*\))*\)|\$\{[^{}"']*\}|\\.))*(?:\s*(?:\?\?|\|\||&&|===|!==|==|!=|>=|<=|>|<|\+|\?|:|AND\b|OR\b)\s*(?:[a-zA-Z_$][\w$]*|\$\{[^{}"']*\}|\d+(?:\.\d+)?|\?|\{[^{}"']*\})(?:\s*(?:(?:\?\.\s*|\.\s*)#?[a-zA-Z_$][\w$]*|(?:\?\.)?\[[^\]]*\]|\((?:[^()]|\([^()]*\))*\)|\$\{[^{}"']*\}|\\.))*)*(?:(?:\s*`)?\s*(?:[,;)\]}]|$)|(?:\s*=>\s*\{?\s*$)|(?:\s*\((?:[^()]|\([^()]*\))*$))/i,
  /(?:[\w$-]*?(?:secret|password|passwd|pwd|token|api[_-]?key)[\w$-]*?)\s*[:=]\s*["'][^"']{0,11}["']/, // short placeholders (component keys, as above)
  // Template literals assembled at runtime: `token = `${a}.${b}``. Allowed only
  // when every character outside an interpolation is a separator, so a literal
  // run long enough to be a credential is still caught.
  /(?:[\w$-]*?(?:secret|password|passwd|pwd|token|api[_-]?key)[\w$-]*?)\s*[:=]\s*`(?:\$\{[^{}`]*\}|[\s.\-_:/+,;=&?#|])*`/i,
  // Scratch OpenAPI probe: conditional random generation, never a literal
  // credential. Pin the complete expression/line so either literal branch or
  // an adjacent credential cannot inherit this exemption.
  /^\s*const token = operatorEnabled \? randomBytes\(32\)\.toString\("hex"\) : null;$/,
  // Verified false positives (2026-09-16 audit):
  /IDENTITY_SECRET_PREFIX/, // runtime-generated: `secret = PREFIX + base64url(randomBytes(32))`
  /secret = suppliedSecret/, // server/agent-identities.mjs:186 — variable reference, not a hardcoded secret
  /secret: imported\?\.token/, // client/agent-setup.mjs:58 — reads the imported token (or generates one at runtime), not a hardcoded secret
  /CODE_ALPHABET\s*=\s*"[0-9A-Z]/, // invite-code alphabet constants, not secrets (extends one char into the value so the per-finding allowlist overlaps the finding)
  /LEGACY_CODE_ALPHABET\s*=\s*"[A-Z]/, // invite-code alphabet constants, not secrets
  /SHARE_CODE_ALPHABET\s*=\s*"[0-9]/, // Crockford 9-char human join-code alphabet demo, not a credential
  /token:\s*"TELEGRAM_BOT_TOKEN"/, // env var NAME as string, not a token value
  /password:\s*form\.querySelector/, // src/auth-signin-ui.js: reads the user's typed password back from the DOM to preserve it across signup/login mode toggles — not a hardcoded secret
  /secret = \(data\.secret \|\| ""\)\.trim\(\)/, // src/agent-signin-ui.js: reads the user's typed identity secret back from the sign-in form's FormData — runtime input, not a hardcoded secret
  /webhookSecret:\s*"TELEGRAM_WEBHOOK_SECRET"/, // env var NAME as string
  /insertCredential\(/, // `token = this.insertCredential(...)` — credential store API
  /base64url\(randomBytes\(/, // runtime-generated random values
  /generateSecret\(\)/, // runtime-generated secrets in fixtures
  /secret = stashed\?\.secret/, // src/app.js: reads the stashed access-request identity secret back from sessionStorage — variable reference, not a hardcoded secret
  /secret = minted\?\.secret/, // src/app.js: reads the freshly minted access-request identity secret — variable reference, not a hardcoded secret
  /process\.env\.[A-Z_]+/, // env var NAMES (not values)
  /^\|.*\|$/, // markdown table rows
  /randomBytes\(/, // runtime-generated: `randomBytes(32).toString("base64url")`
  /\btokens\.get\(/, // `token = tokens.get(tokenId)` — Map lookup, not a secret
  /BASE32_ALPHABET\s*=\s*"[A-Z]/, // TOTP alphabet constant (extends one char into the value for per-finding overlap)
  /GSM7_BASIC\s*=\s*".*/, // GSM-7 SMS alphabet constant (server/sms-outbound.mjs) — character set for segmentation accounting, not a secret.
    // Anchored to the assignment and spanning the value: the charset splits into several high-entropy tokens.
  /github\.com\/Uuriko\/[A-Za-z0-9_.-]+\/(pull|issues)\/\d+/, // repo PR/issue URLs (evidence links)
  /room\.trydemigod\.com\/receipts\/pwr_[0-9a-f]{64}/, // public-work receipt URLs: a pwr_ id is a
    // published content identifier — the anonymous gallery lists every one — not a credential.
    // (F2/README link one real receipt as the worked example.)
  /hidden_files\/claimbond-shadow\/BASELINE-2026-10-05\.md/, // server/claim-reputation.mjs:4 —
    // relative path to the P0 shadow-mode baseline doc, in a header comment. A file path,
    // not a credential; the high-entropy detector joins the path's tokens into a match.
  /\/blob\/main\/docs\//, // docs URLs in discovery configs
  /^\s*secret:\s*<redacted>\s*$/, // literally redacted values
  /\$SCRIPT_DIR/, // shell script variable references
  /^\s*cp\s+"/, // shell copy commands
  /inviteSecretFromText\(/, // `secret = inviteSecretFromText(...)` — clipboard extraction
  /can store a secret:/, // documentation template string
  /tokenPattern\.test\(/, // `token: tokenPattern.test(...) ? ...` — validation, not a secret
  /\.replace\(.*\.toUpperCase\(\)/, // `secret.replace(...).toUpperCase()` — transform, not a secret
  /DUMMY_PASSWORD_VERIFIER\s*=\s*"scrypt/, // slice 2: public placeholder scrypt verifier (hash of a known
    // placeholder password); used only so unknown-email logins cost one scrypt
    // derivation. Not a credential — it is deliberately published in source.
  /AGENT_CARD_PUBLIC_KEY = "e74i9XPv8I1hIhTsVztVupDr6moyCfL\+nGr1HDoOpTc="/, // Owner recovery 2026-09-24: room Agent Card
    // signing PUBLIC key — intentionally committed and published inside the card itself.
    // The private Ed25519 seed is never in the repo (deploy host key file / env only).
  /"sha(?:Full|Url)?":\s*"([0-9a-f]{40}|https:\/\/github\.com\/Uuriko\/project-room\/commit\/[0-9a-f]{40})"/, // receipts-data.mjs: git merge-commit SHAs from public
    // upstream history (verified via `gh api`), not secrets — 40-char hex is the git SHA-1 shape.
  /CITABLE_PROOF_KINDS/, // emissary-lure.mjs (removed on this branch, still on origin/main):
    // constant naming the citable Slice 1 receipt kinds (work/jury/oracle).
    // The `!` prefix in `!CITABLE_PROOF_KINDS.includes(...)` trips the
    // high-entropy detector; it is a code constant, not a secret. Kept so
    // the origin/main-tree diff scan stays false-positive-free.
  // 2026-09-30 (phase-2 gap audit L-P2-17): fixture/check scripts are scanned
  // (no blanket *-fixture.mjs / *-check.mjs skip). Their genuinely-safe
  // placeholder values are allowlisted explicitly below — each entry names
  // the file and why the value is not a credential.
  /^\s*const token\s*=\s*'synthetic-selected-parity-operator-0123456789';\s*$/, // cloudflare/operator-selected-parity.check.mjs —
    // exact Miniflare-only synthetic Operator declaration; never deployed or a real credential
  /synthetic-test-secret/, // scripts/agent-signin-browser-check.mjs:51 — mocked
    // /api/agent-identities route fulfillment; obvious placeholder, not a credential
  /synthetic-test-private-key/, // scripts/agent-signin-browser-check.mjs:51 — same
    // mocked response; obvious placeholder, not a credential
  /synthetic-email-password/, // scripts/email-password-browser-check.mjs:10 —
    // placeholder password typed into a synthetic browser form
  /doesNotMatch\(page\.url\(\), \/pri_\|secret=\|privateKey=\//, // scripts/agent-signin-browser-check.mjs:194 —
    // negative assertion that the URL does NOT contain secrets; the regex text
    // itself is not a credential
  /doesNotMatch\(page\.url\(\), \/password=\|new-email-password\//, // scripts/email-password-browser-check.mjs:37 —
    // negative assertion; the regex text itself is not a credential
  /BCVxsr7N_eNgVRqvHtD0zTZsEc6/, // scripts/human-push-browser-check.mjs:13,
    // cloudflare/store-worker.test-fixture.mjs:101 — Web Push p256dh PUBLIC key
    // (shared test vector, also in tests/); public by design, grants nothing
  /BTBZMqHH6r4Tts7J_aSIgg/, // scripts/human-push-browser-check.mjs:14,
    // cloudflare/store-worker.test-fixture.mjs:101 — Web Push `auth` test vector
    // (16 bytes, shared across tests/web-push.test.js etc.) paired with a fake
    // FCM endpoint; a fixture value, not a real subscription credential
  /synthetic-not-for-export/, // scripts/result-copy-agent-fixture.mjs:20 —
    // example.invalid URL token; obvious placeholder, not a credential
  /token=not-for-export/, // scripts/result-copy-browser-check.mjs:23 —
    // example.invalid URL token; obvious placeholder, not a credential
  /\/api\/agent-wakes\/poll\?hostId=my-runtime/, // server/agent-discovery.mjs —
    // onboarding-skill docs example of the wake poll URL (Step 5b). No
    // credentials on the line; the query string trips the high-entropy
    // detector. Overlaps only the docs URL span, so a real secret on the
    // same line still flags (per-finding allowlist).
  // Component-key companions to the generic-secret widening (same change):
  // a quoted SNAKE_UPPER value containing an underscore is an env var NAME,
  // not a value (mirrors the process.env entry above). The value side has
  // no case-insensitive flag and is anchored to the complete quoted value
  // plus a terminator: with /i the [A-Z] classes also matched lowercase,
  // which exempted any snake_case credential value (sk_test_..., ghp_...,
  // a snake_case passphrase) assigned to a component key (R7 defect, fixed
  // in F1W2-T7b). Only a complete genuine SNAKE_UPPER name is exempt; the
  // key side keeps lower/Upper/UPPER keyword spellings explicitly.
  /["']?(?:[\w$-]*?(?:secret|password|passwd|pwd|token|SECRET|PASSWORD|PASSWD|PWD|TOKEN|Secret|Password|Passwd|Pwd|Token)[\w$-]*?)["']?\s*[:=]\s*["'][A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["'](?=\s*(?:[,;)\]}]|$))/,
  // A value led by template interpolations is assembled at runtime; only
  // separators may follow an interpolation, up to a terminator, so a
  // literal tail still flags.
  /["']?(?:[\w$-]*?(?:secret|password|passwd|pwd|token)[\w$-]*?)["']?\s*[:=]\s*(?:\$\{[^{}`]*\}[\s.\-_:/+,;=&?#|]*)+([,;)\]}]|$)/i,
  /secret-scan-diff: \$\{/, // scripts/secret-scan-diff.mjs — the diff gate's own
    // log prefix inside a template literal; the value is an interpolation
    // (a findings count), not a credential.

  // Endpoint declarations (exact spans, pinned so a credential-bearing URL such as
  // https://user:secret@host still flags): OAuth token endpoint locators, not tokens.
  /GITHUB_TOKEN_URL = "https:\/\/github\.com\/login\/oauth\/access_token"/,
  /tokenUrl = 'https:\/\/oauth2\.googleapis\.com\/token'/,
  /tokenEndpoint = 'https:\/\/oauth2\.googleapis\.com\/token'/,
  /GMAIL_TOKEN_URL = "https:\/\/oauth2\.googleapis\.com\/token"/,
  // #5689 rebase (2026-11-10): identifier-component key names newly widen generic-secret, which
  // flags these existing lines on main. Each entry pins the exact finding span and was read by hand:
  // test/check fixture placeholders (fixture-*, synthetic-*, dummy-*, *-0123456789), env var / header
  // NAMES, user-facing copy, SQL text, and code expressions. None is a real credential.
  /EXPORT_TOKEN = "export-token-value-0123456789"/,
  /RESTORE_TOKEN = "restore-token-value-0123456789"/,
  /SHARED_TOKEN = "one-value-in-both-secrets-0123456789"/,
  /LEGACY_TOKEN = "legacy-backup-token-value-0123456789"/,
  /restoreToken='synthetic-redaction-restore-1101-000000'/,
  /access_token: 'fixture-access'/,
  /refresh_token: 'fixture-refresh'/,
  /ROOM_GOOGLE_CLIENT_SECRET: 'synthetic-google-client-secret'/,
  /'X-Telegram-Bot-Api-Secret-Token': 'not-the-configured-secret-0123'/,
  /clientSecret: 'dummy-github-fixture-secret'/,
  /clientSecret: 'fixture-secret'/,
  /clientSecret = "dummy-google-fixture-secret"/,
  /WEBHOOK_SECRET = "fixture-webhook-secret-0123456789"/,
  /TELEGRAM_BOT_TOKEN: "123456789:AAFakeFakeFakeFakeFakeFakeFakeFakeFa"/,
  /TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET/,
  /storedSecret: "older-fixture-secret-9876543210"/,
  /oldPassword = 'synthetic-old-password'/,
  /newPassword = 'synthetic-new-password'/,
  /SECRET_DM = `qa2-private-dm-\$\{stamp\}`;/,
  /slotToken: "recovery-slot"/,
  /refreshToken: 'invented-recovery-token'/,
  /password-reset-code:v1\\0\$\{account\?\.accountId/,
  /"secret":"<saved-identity-secret>"/,
  /fencing_token=\?`\)\.run\(agentId,/,
  /"identity-secret": "Authorization:/,
  /secret" : "identitySecret"/,
  /LISTENER_TOKEN_HEADER = 'x-room-listener-token'/,
  /joinToken: row\.join_mode/,
  /tokenStart:0,depth:0,string:false,escape:false,messageIndex:0,kind:'/,
  /TOKEN_SOURCE = "\(\?:pri_\|rak_\|ga1\\\\\.\)\[A-Za-z0-9_-\]\{8,\}"/,
  /webhookSecretHeader = "x-telegram-bot-api-secret-token"/,
  /TOKEN_DERIVATION_CONTEXT = 'herdr-bridge-v1:'/,
  /token_hash=\?`\)\.get\(tokenHash\)\)/,
  /initialPasswordReset = initialAuthLink\.kind/,
  /"new-password" : "current-password"/,
  /passwordMode = mode\.dataset\.passwordMode/,
  /passwordRecovery = error\.status/,
  /"password-signup" : "password-login"/,
  /TOKEN_KEY = "roomOperatorToken"/,
  // #6104 merge of main (2026-11-11): #5679 and #5524 added scrubber DEFINITIONS that the widened key
  // names now see. Each pins the exact finding span, read by hand: a regex literal that the intake scrub
  // uses to find URI passwords, and a regex SOURCE listing vendor token prefixes. Neither holds a credential.
  /URI_PASSWORD_RE = \/\\b\(\[A-Za-z\]\[A-Za-z0-9\+\.-\]\*:/,
  /VENDOR_TOKEN_SOURCE = "\(\?:ghp_\|gho_\|ghu_/,
];


// Exact non-secret tokens only. Unlike the line allowlist, these suppress
// entropy noise without skipping credential-pattern checks or adjacent tokens.
export const SAFE_ENTROPY_TOKENS = [
  // Public donor provenance paths listed in the runtime package manifest.
  "third_party/vibestack-result-context/LICENSE",
  "third_party/vibestack-result-context/UPSTREAM.md",
  // current-room-events.mjs loop guard: boolean expression of identifiers, not a credential.
  "boundedWindow||trimmed||events.length>=limit||!chunk.hasMore||chunk.next<=scanAfter||source.bytes>=CURRENT_EVENT_SOURCE_BYTES",
  // Public Apache license URL in the home page structured data; not a credential.
  "https://www.apache.org/licenses/LICENSE-2.0",
  // Public relative documentation link embedded by wiki-build, not a credential.
  "ROOM-COORDINATION.md#when-the-room-is-unavailable",
  // Public release artifact URLs in the herdr pin manifest; they contain no
  // credentials. Exact tokens retain scanning of all neighboring values.
  // Both releases are listed: pkg-v2 is the pin this branch introduces,
  // pkg-v1 is still the pin on origin/main, whose tree is scanned with this
  // same config by the zero-false-positives-on-main test. Drop the pkg-v1
  // entries once main's pin manifest is on pkg-v2.
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v1/herdr-linux-aarch64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v1/herdr-linux-x86_64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v1/herdr-macos-aarch64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v1/herdr-macos-x86_64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v2/herdr-linux-aarch64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v2/herdr-linux-x86_64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v2/herdr-macos-aarch64",
  "https://github.com/Uuriko/herdr/releases/download/demigod/pkg-v2/herdr-macos-x86_64",
  // Public operator runbook socket-path example; not an authentication token.
  "HERDR_SOCKET_PATH=/srv/herdr/tenants/T/socket/herdr.sock",
  "ROOM_WATCH_WATERMARK:-$HOME/workspace/goals/agent-swarm-coordination/hidden_files/room-watch-watermark.txt",
  "REHEARSAL_SCRATCH:-$HOME/workspace/rotation-rehearsal",
  "ROTATION_CUTOVER:-$HOME/workspace/pr-board2/scripts/rotation-cutover.sh",
  "repos/$REPO/issues/$OLD_ISSUE/comments?per_page=100",
  "$SCRATCH/fb-repo/fallback/jill-20260926T214500Z.md",
  "$SCRATCH/fb-repo/fallback/codex-20260926T214700Z.md",
  "https://api.github.com/repos/Uuriko/project-room/issues/266/comments?per_page=100&page=$",
  // Well-known PUBLIC token contract addresses — the USDC rail's asset
  // allowlist (server/usdc-payouts.mjs). World-readable on-chain; grant nothing.
  "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC on Base
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC on Solana
  // Public directory-listing target URL from scripts/listings.json (the
  // listing check tracks this public PR). World-readable; grants
  // nothing. Surfaced when E7 Phase 4 moved listings.json from docs/
  // (unscanned prose) into scripts/ (tree-scanned).
  "https://github.com/ARUNAGIRINATHAN-K/awesome-ai-agents-2026/pull/309",
  // Repo-relative archive paths cited by maintained docs/code after the
  // E7 Phase 2 history move (docs/history/ -> archive/docs/history/).
  // File paths, not credentials; the dated filenames push the joined
  // path token over the entropy threshold.
  "archive/docs/history/DESIGN-2026-09-20.md", // DESIGN.md citation
  "archive/docs/history/EXPORT-RETENTION-DELETION.md", // server/room-export-html.mjs header citation
  "archive/docs/history/SAFE-DIAGNOSTICS.md", // docs/INCIDENT-RUNBOOK.md companion citation (also embedded in server/wiki-data.mjs)
  "archive/docs/history/V8-RECOVERY-RUNBOOK.md", // docs/INCIDENT-RUNBOOK.md companion citation (also embedded in server/wiki-data.mjs)
  // Repo-relative archive paths cited after the E7 Phase 3 archive
  // moves. File paths, not credentials; the dated filenames push the
  // joined path token over the entropy threshold.
  "archive/docs/plans/HUMAN-EXPERIENCE-PLAN-20261006.txt", // DESIGN.md citation
  "archive/docs/plans/GROK-DEEP-PLUG-PLAN-2026-09-29.md", // scripts/grok-room-host.mjs pointer string
  // Doc citations in OpenAPI fragment descriptions (server/openapi/fragments/); prose paths, not credentials.
  "docs/PRIVATE-INBOX-FOUNDATION-2026-09-08.md.",
  "docs/PRIVATE-REMINDERS-CHECKPOINT-2026-09-07.md",
  "docs/REPLY-REQUESTS-FOUNDATION-CHECKPOINT-2026-09-08.md",
  // server/share-links.mjs AGENT_INVITE_CODE_PATTERN character classes — invite
  // code shape alphabets (Crockford / base32-ish), not credentials. Exact tokens
  // only; a real credential on the same line still trips pattern rules.
  "0123456789ABCDEFGHJKMNPQRSTVWXYZ",
  "ABCDEFGHJKMNPQRSTUVWXYZ23456789",
];

// Directories scanned: source code where a real secret could hide.
// research/ and docs/ are prose with quoted examples; tests/ use fixtures.
export const SCAN_DIRS = ["server", "src", "scripts", "client", "cloudflare", "deploy", "lanes", "specs"];
export const SCAN_ROOT_FILES = true; // *.mjs in repo root (server.mjs etc.)

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
    } else if (SCAN_EXT.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const root = fileURLToPath(new URL("..", import.meta.url));

function runTreeScan() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    try { files.push(...walk(join(root, dir))); } catch { /* dir may not exist */ }
  }
  if (SCAN_ROOT_FILES) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && SCAN_EXT.test(entry.name)) files.push(join(root, entry.name));
    }
  }
  const filtered = files.filter(f => {
    if (SKIP_FILES.some(re => re.test(f))) return false;
    // Skip this gate's own allowlist doc lines by scanning everything anyway;
    // the ALLOWLIST above handles known-safe matches.
    try { return statSync(f).size <= 2 * 1024 * 1024; } catch { return false; }
  });

  let total = 0;
  for (const file of filtered) {
    let text;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    const findings = scanText(text, { allowlist: ALLOWLIST, safeEntropyTokens: SAFE_ENTROPY_TOKENS, codeContext: isCodeFilePath(file) });
    for (const f of findings) {
      console.error(`secret-scan: ${relative(root, file)}:${f.line} [${f.rule}] ${f.label} (${f.preview})`);
      total++;
    }
  }

  if (total > 0) {
    console.error(`\nsecret-scan: FAIL — ${total} finding(s). Remove the secret or add an allowlist entry with justification.`);
    process.exit(1);
  }
  console.log(`secret-scan: ok — ${files.length} files scanned, no findings.`);
}

// Only run the tree scan when executed directly (check.mjs spawns this
// file); importing it (diff gate, tests) gets the config without side
// effects.
const invokedAsCli =
  process.argv[1] === fileURLToPath(import.meta.url) ||
  (process.argv[1] ?? "").endsWith("/secret-scan-check.mjs") ||
  (process.argv[1] ?? "").endsWith("\\secret-scan-check.mjs");
if (invokedAsCli) runTreeScan();
