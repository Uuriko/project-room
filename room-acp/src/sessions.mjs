// Provider sessions are resumable only in the same Room and execution context.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { onPath } from "./agents.mjs";
import { configDir } from "./credentials.mjs";
import { normalizeBase } from "./link.mjs";
import { atomicPrivateJson, ensurePrivateDirectory, readPrivateJson } from "./private-files.mjs";

const LIMIT = 200;
const BYTES = 512 * 1024;
const PROFILE_LOCATIONS = ["HOME", "CODEX_HOME", "CODEX_PATH", "XDG_CONFIG_HOME", "XDG_CONFIG_DIRS",
  "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_STATE_HOME", "APPDATA", "LOCALAPPDATA", "USERPROFILE"];
const nonempty = value => typeof value === "string" && value.length > 0;
const validEntry = value => nonempty(value) && Buffer.byteLength(JSON.stringify(value)) <= 1024;

function realPath(path) {
  try { return realpathSync(path); } catch { return path; }
}

export function resolveSessionWorkspace(cwd = process.cwd()) {
  return realPath(resolve(cwd));
}

function contextDigest(connection, candidate, cwd, env, mode) {
  const { apiBase, roomId, hostId, memberId, identityId } = connection ?? {};
  if (![apiBase, roomId, hostId, memberId, identityId, candidate?.command].every(nonempty)
    || !Array.isArray(candidate.args) || !candidate.args.every(arg => typeof arg === "string")) return null;
  let base;
  try { base = normalizeBase(apiBase); } catch { return null; }
  const workspace = resolveSessionWorkspace(cwd);
  const command = candidate.command;
  const searchPath = env.PATH?.split(delimiter).map(path => resolve(workspace, path)).join(delimiter);
  const executable = /[/\\]/.test(command) ? resolve(workspace, command) : onPath(command, { ...env, PATH: searchPath });
  if (!executable) return null;
  // Scope inputs may contain private paths or adapter arguments. Store only
  // their digest, with no complete environment or credential in the tuple.
  return createHash("sha256").update(JSON.stringify([base, roomId, memberId, identityId, hostId,
    workspace, candidate.id ?? null, realPath(executable), candidate.args, mode,
    PROFILE_LOCATIONS.map(key => env[key] ?? null)])).digest("hex");
}

export class SessionMap {
  constructor({ connection, candidate, cwd = process.cwd(), env = process.env, mode = null, persist = true }) {
    this.identityId = connection?.identityId;
    this.scope = persist ? contextDigest(connection, candidate, cwd, env, mode) : null;
    this.directory = this.scope ? configDir(env) : null;
    // An unversioned map cannot establish where its provider sessions ran.
    this.path = this.scope ? join(this.directory, `sessions-v2-${this.scope}.json`) : null;
    this.map = new Map();
    if (!this.path) return;
    try {
      const saved = readPrivateJson(this.path, BYTES);
      if (saved?.version !== 2 || saved.scope !== this.scope || !Array.isArray(saved.entries) || saved.entries.length > LIMIT
        || !saved.entries.every(entry => Array.isArray(entry) && entry.length === 2 && entry.every(validEntry))) return;
      const entries = new Map(saved.entries);
      if (entries.size === saved.entries.length) this.map = entries;
    } catch (error) {
      if (error.code !== "ENOENT") this.path = null;
    }
  }
  verifyIdentity(identityId) {
    if (identityId === this.identityId) return;
    // A saved connection can outlive its Room binding. Keep running without
    // resuming or writing a provider session under the old identity.
    this.path = null;
    this.map.clear();
  }
  get(threadKey) { return this.map.get(threadKey) ?? null; }
  set(threadKey, sessionId) {
    if (!validEntry(threadKey) || !validEntry(sessionId)) return;
    this.map.delete(threadKey); this.map.set(threadKey, sessionId);
    while (this.map.size > LIMIT) this.map.delete(this.map.keys().next().value);
    if (this.path) {
      ensurePrivateDirectory(this.directory, { recursive: true });
      atomicPrivateJson(this.path, { version: 2, scope: this.scope, entries: [...this.map] }, { maxBytes: BYTES });
    }
  }
}
