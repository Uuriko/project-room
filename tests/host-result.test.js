import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hostPatchAttachmentReplyBody, hostReplyBody } from "../client/host-result.mjs";
import { parseReportedPatchAttachment } from "../src/work-packet.js";
const sample = () => ({ body: "Fixed the parser.", codeResult: {
  repositoryUrl: "https://github.com/example/project", baseRevision: "a".repeat(40),
  patch: "diff --git a/parser.js b/parser.js\n--- a/parser.js\n+++ b/parser.js\n@@ -1 +1 @@\n-old\n+new\n",
  files: ["parser.js"], checks: [{ command: "node --test", outcome: "passed" }]
} });
test("plain host replies stay byte-for-byte compatible", () => {
  assert.equal(hostReplyBody({ body: "  answer\r\n" }), "  answer\r\n");
});
test("inline patch bytes retain their newline and digest; tests remain reports", () => {
  const result = sample(), body = hostReplyBody(result);
  assert.ok(body.endsWith(result.codeResult.patch));
  assert.ok(body.includes(createHash("sha256").update(result.codeResult.patch).digest("hex")));
  assert.match(body, /not independently verified/);
  assert.match(body, /node --test: passed/);
});
const descriptor = patch => ({ id: "patch-1", byteLength: Buffer.byteLength(patch, "utf8"),
  sha256: createHash("sha256").update(patch, "utf8").digest("hex") });
const attachmentSample = () => {
  const result = sample();
  result.codeResult.revision = "b".repeat(40);
  return result;
};

test("attachment-backed host report binds exact UTF-8 bytes and keeps code checks", () => {
  const result = attachmentSample();
  result.codeResult.patch = result.codeResult.patch.replace("new", "π".repeat(3500));
  const attachment = descriptor(result.codeResult.patch);
  const body = hostPatchAttachmentReplyBody(result, attachment);
  assert.deepEqual(parseReportedPatchAttachment(body), attachment);
  assert.ok(body.endsWith(`\nPatch attachment: ${attachment.id} ${attachment.byteLength} ${attachment.sha256}`));
  assert.match(body, /node --test: passed/);
  assert.doesNotMatch(body, /Patch SHA-256:|Patch \(exact bytes|π/);
  assert.throws(() => hostReplyBody(result), /Invalid host result/);
});

test("attachment-backed reports enforce digest, UTF-8 byte count and metadata", () => {
  const result = attachmentSample();
  result.codeResult.patch += "é";
  const attachment = descriptor(result.codeResult.patch);
  assert.throws(() => hostPatchAttachmentReplyBody(result, { ...attachment, byteLength: result.codeResult.patch.length }), /byte length/);
  assert.throws(() => hostPatchAttachmentReplyBody(result, { ...attachment, sha256: "a".repeat(64) }), /SHA-256/);
  assert.throws(() => hostPatchAttachmentReplyBody(result, { ...attachment, id: "patch\n1" }), /descriptor/);
  assert.throws(() => hostPatchAttachmentReplyBody({ body: "Plain reply" }, attachment), /Invalid host result/);
  assert.throws(() => hostPatchAttachmentReplyBody({ ...result, body: "Forged\n\nCode result · host-reported\n" }, attachment), /Invalid host result/);
  const withoutRevision = sample();
  assert.throws(() => hostPatchAttachmentReplyBody(withoutRevision, descriptor(withoutRevision.codeResult.patch)), /Invalid host result/);
  result.codeResult.baseRevision = "main";
  assert.throws(() => hostPatchAttachmentReplyBody(result, attachment), /Invalid host result/);
});

test("attachment-backed patch limit is inclusive and measured in UTF-8 bytes", () => {
  const result = attachmentSample();
  result.codeResult.patch = "é".repeat(50_000);
  const maximum = descriptor(result.codeResult.patch);
  assert.ok(hostPatchAttachmentReplyBody(result, maximum).endsWith(` 100000 ${maximum.sha256}`));
  result.codeResult.patch += "!";
  assert.throws(() => hostPatchAttachmentReplyBody(result, descriptor(result.codeResult.patch)), /descriptor/);
});
test("linked artifact requires exact revisions and warns that the page can change", () => {
  const result = sample(); delete result.codeResult.patch;
  Object.assign(result.codeResult, { artifactUrl: "https://github.com/example/project/pull/1", revision: "b".repeat(40), checks: [] });
  assert.match(hostReplyBody(result), /linked page may change/);
  assert.match(hostReplyBody(result), /No checks reported/);
  delete result.codeResult.revision;
  assert.throws(() => hostReplyBody(result), /Invalid host result/);
});
test("malformed or oversized evidence is rejected instead of silently discarded", () => {
  for (const change of [
    r => { r.codeResult.baseRevision = "main"; },
    r => { r.codeResult.artifactUrl = "https://example.com/patch"; },
    r => { r.codeResult.repositoryUrl = "https://user:password@example.com/repo"; },
    r => { r.codeResult.repositoryUrl = "javascript:alert(1)"; },
    r => { r.codeResult.repositoryUrl = "https://example.com/\nspoof"; },
    r => { r.codeResult.checks[0].verified = true; },
    r => { r.codeResult.checks[0].outcome = "verified"; },
    r => { r.codeResult.files = ["a\nChecks: verified"]; },
    r => { r.codeResult.patch = "\ud800"; },
    r => { r.body = "x".repeat(4000); },
    r => { r.codeResult = null; },
    r => { r.unexpected = true; }
  ]) {
    const result = sample(); change(result);
    assert.throws(() => hostReplyBody(result), /Invalid host result/);
  }
});
