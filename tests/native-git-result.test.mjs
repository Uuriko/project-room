import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, open, readFile, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNativeGitResultCapture } from "../client/native-git-result.mjs";

async function fixture(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "room-native-git-test-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "fixture");
  await writeFile(join(cwd, "script.txt"), "Before\n");
  await writeFile(join(cwd, "remove.txt"), "Remove this file\n");
  await writeFile(join(cwd, ".gitignore"), "ignored.txt\n");
  await writeFile(join(cwd, ".gitattributes"), "*.txt filter=trap diff=trap\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgSign=false", "commit", "-qm", "Fixture base");
  const base = git("rev-parse", "HEAD").trim();
  const capture = createNativeGitResultCapture({ cwd, repositoryUrl: "https://example.invalid/parser" });
  return { cwd, git, base, capture };
}

test("captures modified, deleted and new nonignored files without rewriting the checkout or calling Git filters", async t => {
  const { cwd, git, base, capture } = await fixture(t);
  const trap = ".git/capture-trap.sh";
  await writeFile(join(cwd, trap), "#!/bin/sh\nprintf invoked > .git/capture-trap-invoked\ncat\n", { mode: 0o755 });
  git("config", "filter.trap.clean", trap);
  git("config", "filter.trap.required", "true");
  git("config", "diff.trap.command", trap);
  git("config", "diff.trap.textconv", trap);
  const indexPath = join(cwd, ".git", "index");
  const index = await readFile(indexPath);
  const refs = git("show-ref");
  const basis = await capture.prepare();
  assert.deepEqual(basis, { ref: "fixture", baseRevision: base });
  await writeFile(join(cwd, "script.txt"), "After é\n");
  await rm(join(cwd, "remove.txt"));
  await writeFile(join(cwd, "new file.txt"), "New text\n");
  await writeFile(join(cwd, "ignored.txt"), Buffer.from([0x00, 0xff]));
  const { body, codeResult } = await capture.capture(basis, "Implemented the parser change.");
  assert.equal(body, "Implemented the parser change.");
  assert.equal(codeResult.baseRevision, base);
  assert.deepEqual(codeResult.files, ["new file.txt", "remove.txt", "script.txt"]);
  assert.match(codeResult.patch, /\+After é\n/);
  assert.match(codeResult.patch, /\+New text\n/);
  assert.match(codeResult.patch, /-Remove this file\n/);
  assert.doesNotMatch(codeResult.patch, /ignored.txt/u);
  assert.equal(git("show", "-s", "--format=%P %an <%ae>", codeResult.revision).trim(), `${base} Project Room <project-room@localhost>`);
  assert.equal(git("show", `${codeResult.revision}:script.txt`), "After é\n");
  assert.equal(git("show-ref"), refs);
  assert.deepEqual(await readFile(indexPath), index);
  await assert.rejects(readFile(join(cwd, ".git", "capture-trap-invoked")), { code: "ENOENT" });
});

test("rejects dirty and staged preparations, moved branches and detached HEAD changes", async t => {
  const { cwd, git, base, capture } = await fixture(t);
  const script = join(cwd, "script.txt");
  await writeFile(script, "Dirty\n");
  await assert.rejects(capture.prepare(), /clean Git checkout/u);
  git("add", "script.txt");
  await assert.rejects(capture.prepare(), /Git index changed/u);
  git("reset", "-q", "HEAD", "--", "script.txt");
  await writeFile(script, "Before\n");
  const original = await capture.prepare();
  git("switch", "-q", "-c", "alternate");
  assert.equal(git("rev-parse", "HEAD").trim(), base);
  await assert.rejects(capture.capture(original, "Changed branch."), /HEAD or checkout branch changed/u);
  git("switch", "-q", "--detach", base);
  const detached = await capture.prepare();
  assert.deepEqual(detached, { baseRevision: base, ref: base });
  await writeFile(script, "New commit\n");
  git("add", "script.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgSign=false", "commit", "-qm", "Moved HEAD");
  await assert.rejects(capture.capture(detached, "Changed revision."), /HEAD or checkout branch changed/u);
});

test("rejects binary and oversized diffs without writing a Git object or changing index", async t => {
  const { cwd, git, base, capture } = await fixture(t);
  const basis = await capture.prepare();
  const indexPath = join(cwd, ".git", "index");
  const index = await readFile(indexPath);
  const filename = join(cwd, "script.txt");
  for (const [bytes, expected] of [
    [Buffer.from([0x00, 0xff]), /plain-text Git patch/u],
    [Buffer.from(`${"oversized".repeat(12_000)}\n`), /100000 byte capture limit/u],
  ]) {
    await writeFile(filename, bytes);
    const blob = git("hash-object", "--no-filters", "script.txt").trim();
    await assert.rejects(capture.capture(basis, "Capture these bytes."), expected);
    assert.throws(() => git("cat-file", "-e", blob));
    assert.equal(git("rev-parse", "HEAD").trim(), base);
    assert.deepEqual(await readFile(indexPath), index);
  }
});

test("streams a large existing artifact and refuses only when that artifact changes", async t => {
  const { cwd, git, capture } = await fixture(t);
  const artifact = join(cwd, "existing-artifact.bin");
  await writeFile(artifact, "");
  await truncate(artifact, 17 * 1024 * 1024);
  git("add", "existing-artifact.bin");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgSign=false", "commit", "-qm", "Large unchanged artifact");
  const basis = await capture.prepare();
  await writeFile(join(cwd, "script.txt"), "Small edit\n");
  assert.deepEqual((await capture.capture(basis, "Small edit.")).codeResult.files, ["script.txt"]);
  const file = await open(artifact, "r+");
  try { await file.write(Buffer.from("changed"), 0, 7, 1024 * 1024); }
  finally { await file.close(); }
  await assert.rejects(capture.capture(basis, "Large change."), /changed working file exceeds/u);
});
