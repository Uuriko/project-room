import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { resultPatchFileLimit } from "../src/work-packet.js";

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const maxObjectBytes = 16 * 1024 * 1024;
const maxCaptureBytes = 32 * 1024 * 1024;
const diffOptions = ["--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--no-relative",
  "--ignore-submodules=none", "--src-prefix=a/", "--dst-prefix=b/", "--full-index", "--diff-algorithm=myers",
  "--no-indent-heuristic", "--unified=3"];
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes, description) {
  try { return decoder.decode(bytes); }
  catch { throw new Error(`${description} is not well-formed UTF-8`); }
}

function names(bytes) {
  const list = decode(bytes, "Git path list");
  if (!list) return [];
  if (!list.endsWith("\0")) throw new Error("Git returned an incomplete path list");
  return list.slice(0, -1).split("\0");
}

function pathParts(path) {
  const parts = path.split("/");
  if (/[\u0000-\u001f\u007f]/u.test(path) || parts.some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
    throw new Error("The checkout contains a path that cannot be captured safely");
  return parts;
}

function blobId(bytes, algorithm) {
  return createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function unchangedFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode &&
    before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

async function readWorkingEntry(root, path, base, trustMode, algorithm, signal) {
  const parts = pathParts(path);
  let filename = root, metadata;
  try {
    for (const [index, part] of parts.entries()) {
      filename = join(filename, part);
      metadata = await lstat(filename, { bigint: true });
      if (index < parts.length - 1 && !metadata.isDirectory()) {
        if (metadata.isSymbolicLink()) throw new Error("A working path unexpectedly passes through a symbolic link");
        return null;
      }
    }
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return base?.mode === "160000" ? base : null;
    throw error;
  }
  if (base?.mode === "160000") {
    if (metadata.isDirectory() && (await readdir(filename)).length === 0) return base;
    throw new Error("Capture requires submodule directories to remain uninitialized");
  }
  if (metadata.isDirectory()) return null; // A tracked file can be replaced by a directory.
  if (metadata.isSymbolicLink()) {
    if (base?.mode !== "120000") throw new Error("Capture does not include new or changed symbolic links");
    const bytes = await readlink(filename, { encoding: "buffer" });
    return { mode: "120000", bytes };
  }
  if (!metadata.isFile() || base?.mode === "120000") throw new Error("Capture only supports changes to regular files");
  const executable = trustMode ? Boolean(metadata.mode & 0o100n) : base?.mode === "100755";
  const mode = executable ? "100755" : "100644";
  const large = metadata.size > BigInt(maxObjectBytes);
  const tooLarge = () => new Error("A changed working file exceeds the 16 MiB capture limit");
  if (large && (base?.mode !== mode || metadata.size > BigInt(Number.MAX_SAFE_INTEGER))) throw tooLarge();
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!unchangedFile(metadata, await file.stat({ bigint: true }))) throw new Error("A working file changed during capture");
    const size = Number(metadata.size);
    const bytes = Buffer.alloc(large ? 128 * 1024 : size);
    const hash = large ? createHash(algorithm).update(`blob ${size}\0`) : null;
    let offset = 0;
    while (offset < size) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, large ? 0 : offset, Math.min(bytes.length, size - offset), offset);
      if (bytesRead === 0) throw new Error("A working file changed during capture");
      if (hash) hash.update(bytes.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (!unchangedFile(metadata, await file.stat({ bigint: true })) || !unchangedFile(metadata, await lstat(filename, { bigint: true })))
      throw new Error("A working file changed during capture");
    if (hash) {
      if (hash.digest("hex") !== base.id) throw tooLarge();
      return base;
    }
    return { mode, bytes };
  } finally { await file.close(); }
}

export function createNativeGitResultCapture({ cwd, repositoryUrl, gitCommand = "/usr/bin/git" }) {
  if (!isAbsolute(cwd ?? "") || !isAbsolute(gitCommand)) throw new Error("Use absolute checkout and Git executable paths");
  let url;
  try { url = new URL(repositoryUrl); } catch { throw new Error("Choose a credential-free HTTPS repository URL"); }
  if (url.protocol !== "https:" || url.username || url.password || /[\s<>]/u.test(repositoryUrl) || repositoryUrl.length > 1024)
    throw new Error("Choose a credential-free HTTPS repository URL");
  const root = resolve(cwd);
  const bases = new WeakMap();
  const environment = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1", GIT_AUTHOR_NAME: "Project Room", GIT_AUTHOR_EMAIL: "project-room@localhost",
    GIT_COMMITTER_NAME: "Project Room", GIT_COMMITTER_EMAIL: "project-room@localhost",
  };

  function git(args, { signal, overrides, input, limit = maxCaptureBytes, allowMissing = false } = {}) {
    signal?.throwIfAborted();
    return new Promise((resolveCommand, reject) => {
      const child = execFile(gitCommand, ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
        "-c", "core.quotePath=true", "-c", "commit.gpgSign=false", ...args],
      { cwd: root, env: { ...environment, ...overrides }, signal, encoding: "buffer", maxBuffer: limit }, (error, stdout) => {
        if (signal?.aborted) return reject(signal.reason);
        if (!error || allowMissing && error.code === 1) return resolveCommand(stdout);
        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && args[0] === "diff")
          return reject(new Error(`Git patch exceeds the ${resultPatchFileLimit} byte capture limit`));
        reject(new Error(`Git ${args[0]} failed in the capture checkout`));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }

  async function currentBasis(signal) {
    const top = decode(await git(["rev-parse", "--show-toplevel"], { signal }), "Git checkout root").trimEnd();
    if (top !== root || await realpath(root) !== root) throw new Error("Capture must run at the real Git checkout root");
    const baseRevision = (await git(["rev-parse", "--verify", "HEAD^{commit}"], { signal })).toString().trim();
    const fullRef = decode(await git(["symbolic-ref", "--quiet", "HEAD"], { signal, allowMissing: true }), "Git branch").trim();
    if (!objectId.test(baseRevision) || fullRef && !fullRef.startsWith("refs/heads/")) throw new Error("Capture requires a Git commit and a local branch or detached HEAD");
    const ref = fullRef ? fullRef.slice("refs/heads/".length) : baseRevision;
    return { baseRevision, fullRef, ref };
  }

  async function requireCleanIndex(base, signal) {
    const staged = await git(["diff", "--cached", "--name-only", "-z", ...diffOptions, base, "--"], { signal });
    if (staged.length) throw new Error("The Git index changed; capture requires an unstaged working tree");
  }

  async function collectChanges(baseRevision, signal) {
    const algorithm = baseRevision.length === 40 ? "sha1" : "sha256";
    const tree = await git(["ls-tree", "-rz", "--full-tree", baseRevision], { signal });
    const untracked = await git(["ls-files", "--others", "--exclude-standard", "-z", "--"], { signal });
    const trustMode = (await git(["config", "--type=bool", "--get", "core.filemode"], { signal, allowMissing: true })).toString().trim() !== "false";
    const entries = new Map();
    for (const record of names(tree)) {
      const match = /^(100644|100755|120000|160000) (?:blob|commit) ([a-f0-9]+)\t(.+)$/s.exec(record);
      if (!match || !objectId.test(match[2])) throw new Error("Capture found an unsupported Git tree entry");
      entries.set(match[3], { mode: match[1], id: match[2] });
    }
    for (const path of names(untracked)) if (!entries.has(path)) entries.set(path, null);
    const changes = [];
    let capturedBytes = 0;
    for (const [path, base] of entries) {
      signal?.throwIfAborted();
      const working = await readWorkingEntry(root, path, base, trustMode, algorithm, signal);
      if (working === base) continue;
      if (!working) { changes.push({ path }); continue; }
      const id = blobId(working.bytes, algorithm);
      if (base?.mode === working.mode && base.id === id) continue;
      if (working.mode === "120000" || base?.mode === "120000") throw new Error("Capture does not include new or changed symbolic links");
      capturedBytes += working.bytes.length;
      if (capturedBytes > maxCaptureBytes) throw new Error("Changed file data exceeds the 32 MiB capture scan limit");
      changes.push({ path, id, ...working });
    }
    return changes;
  }

  async function requireSameBasis(basis, signal) {
    const current = await currentBasis(signal);
    if (current.baseRevision !== basis.baseRevision || current.fullRef !== basis.fullRef)
      throw new Error("Git HEAD or checkout branch changed during the turn");
    await requireCleanIndex(basis.baseRevision, signal);
  }

  return {
    async prepare({ signal } = {}) {
      const selected = await currentBasis(signal);
      await requireCleanIndex(selected.baseRevision, signal);
      if ((await collectChanges(selected.baseRevision, signal)).length) throw new Error("Start with a clean Git checkout before capturing a turn");
      await requireSameBasis(selected, signal);
      const basis = Object.freeze({ baseRevision: selected.baseRevision, ref: selected.ref });
      bases.set(basis, selected);
      return basis;
    },

    async capture(basis, body, { signal } = {}) {
      const selected = bases.get(basis);
      if (!selected || typeof body !== "string" || !body.trim() || !body.isWellFormed() || body.length > 4096)
        throw new Error("Capture requires its prepared checkout basis and a bounded host message");
      await requireSameBasis(selected, signal);
      const { baseRevision } = selected;
      const changes = await collectChanges(baseRevision, signal);
      if (!changes.length) throw new Error("The turn did not leave any Git changes to capture");
      if (changes.length > 30 || changes.some(change => change.path.length > 256))
        throw new Error("Capture supports up to 30 changed paths of at most 256 characters each");
      const directory = await mkdtemp(join(tmpdir(), "room-git-result-"));
      try {
        // Rejected captures only write to this temporary object database.
        const objects = join(directory, "objects");
        await mkdir(join(objects, "info"), { recursive: true });
        const oldObjects = decode(await git(["rev-parse", "--path-format=absolute", "--git-path", "objects"], { signal }), "Git object directory").trimEnd();
        if (!isAbsolute(oldObjects) || /[\r\n]/u.test(oldObjects)) throw new Error("Cannot isolate the Git objects for capture");
        await writeFile(join(objects, "info", "alternates"), `${oldObjects}\n`, { mode: 0o600 });
        const overrides = { GIT_OBJECT_DIRECTORY: objects, GIT_INDEX_FILE: join(directory, "index") };
        const options = { signal, overrides };
        await git(["read-tree", baseRevision], options);
        for (const change of changes) {
          if (!change.bytes) continue;
          const stored = (await git(["hash-object", "--no-filters", "-w", "--stdin"], { ...options, input: change.bytes })).toString().trim();
          if (stored !== change.id) throw new Error("Git did not store the exact captured file bytes");
        }
        // Remove entries first so a file can replace a directory or vice versa.
        const indexEntries = changes.map(({ path }) => `0 ${"0".repeat(baseRevision.length)}\t${path}\0`)
          .concat(changes.filter(change => change.bytes).map(({ mode, id, path }) => `${mode} ${id}\t${path}\0`));
        await git(["update-index", "-z", "--index-info"], { ...options, input: indexEntries.join("") });
        const tree = (await git(["write-tree"], options)).toString().trim();
        const patchBytes = await git(["diff", ...diffOptions, baseRevision, tree, "--"], { ...options, limit: resultPatchFileLimit + 1 });
        if (patchBytes.length > resultPatchFileLimit) throw new Error(`Git patch exceeds the ${resultPatchFileLimit} byte capture limit`);
        const patch = decode(patchBytes, "Git patch");
        if (!patch.startsWith("diff --git ") || patch.includes("\0") || /^(?:GIT binary patch|Binary files .+ differ)$/m.test(patch))
          throw new Error("Capture requires a complete plain-text Git patch");
        const files = names(await git(["diff", "--name-only", "-z", ...diffOptions, baseRevision, tree, "--"], options));
        const verifyOptions = { signal, overrides: { ...overrides, GIT_INDEX_FILE: join(directory, "verification-index") } };
        await git(["read-tree", baseRevision], verifyOptions);
        await git(["apply", "--cached", "--whitespace=nowarn", "-"], { ...verifyOptions, input: patchBytes });
        if ((await git(["write-tree"], verifyOptions)).toString().trim() !== tree)
          throw new Error("The captured patch did not reproduce its exact Git tree");
        const revision = (await git(["commit-tree", tree, "-p", baseRevision, "--no-gpg-sign", "-m", "Project Room captured changes"], options)).toString().trim();
        if (!objectId.test(revision)) throw new Error("Git did not produce an exact capture revision");
        const pack = await git(["pack-objects", "--stdout", "--revs"], { ...options, input: `${revision}\n^${baseRevision}\n` });
        await requireSameBasis(selected, signal);
        await git(["unpack-objects", "-q"], { signal, input: pack });
        const written = await git(["diff", ...diffOptions, baseRevision, revision, "--"], { signal, limit: resultPatchFileLimit + 1 });
        if (!written.equals(patchBytes)) throw new Error("The published Git object did not reproduce the captured patch");
        return { body, codeResult: { repositoryUrl, baseRevision, revision, patch, files, checks: [] } };
      } finally { await rm(directory, { recursive: true, force: true }); }
    },
  };
}
