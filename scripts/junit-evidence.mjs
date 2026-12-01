import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const MAX_JUNIT_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_FAILURE_TEXT = 64 * 1024;
const XML_CHUNK_CHARS = 16 * 1024;
const CONTAINERS = new Set(["testsuites", "testsuite"]);
const TOTAL = /^\s*(tests|pass|fail|skipped|cancelled|todo|duration_ms)\s+([\d.]+)\s*$/;

class InvalidJunitEvidence extends Error {}

export function readJunitXml(path) {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_JUNIT_BYTES) return "";
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    // A reporter still appending to the file has not produced stable evidence.
    return length === stat.size ? buffer.toString("utf8", 0, length) : "";
  } finally {
    closeSync(fd);
  }
}

// Structural parsing only. Incomplete evidence produces no case, suite,
// or timing. Callers still use the test process status for the CI verdict.
export function parseJunitEvidence(xml, { workIntake = false } = {}) {
  const incomplete = { complete: false, cases: [], suites: [], totals: {} };
  const text = String(xml ?? "");
  if (Buffer.byteLength(text) > MAX_JUNIT_BYTES) return incomplete;

  const frames = [], cases = [], suites = [], totals = {};
  // In a clean checkout callers can load this module without parsing evidence.
  const parser = require("sax").parser(true, { strictEntities: true });
  let rootSeen = false;
  parser.onerror = parser.ondoctype = () => { throw new InvalidJunitEvidence(); };
  if (workIntake) parser.onsgmldeclaration = parser.onerror;
  parser.onopentag = ({ name, attributes }) => {
    if (frames.length >= MAX_DEPTH) throw new InvalidJunitEvidence();
    const parent = frames.at(-1);
    const frame = { suite: parent?.suite, failure: parent?.failure };
    if (!parent) {
      if (rootSeen || !CONTAINERS.has(name) || (workIntake && name !== "testsuites")) throw new InvalidJunitEvidence();
      rootSeen = true;
      frame.container = true;
    } else if (workIntake && name === "testsuites") {
      throw new InvalidJunitEvidence();
    } else if (parent.container && name === "testsuite") {
      frame.container = true;
    }
    if (frame.container && name === "testsuite") {
      frame.suite = { attributes, parent: parent?.suite };
      suites.push(frame.suite);
    }
    if (parent?.container && name === "testcase") {
      frame.testcase = { attributes, suite: frame.suite };
    } else if (workIntake && name === "testcase") {
      throw new InvalidJunitEvidence();
    }
    if (parent?.testcase && name === "skipped") parent.testcase.skipped = true;
    if (name === "failure" || name === "error") {
      if (parent?.testcase && !parent.testcase.failure) {
        frame.failure = { name, attributes, text: "" };
        parent.testcase.failure = frame.failure;
      } else if (workIntake) {
        throw new InvalidJunitEvidence();
      }
    }
    frames.push(frame);
  };
  parser.ontext = parser.oncdata = value => {
    const failure = frames.at(-1)?.failure;
    if (failure) failure.text += value.slice(0, MAX_FAILURE_TEXT - failure.text.length);
  };
  parser.onclosetag = () => {
    const { testcase } = frames.pop();
    if (testcase) cases.push(testcase);
  };
  parser.oncomment = value => {
    if (frames.length > 1) return;
    const match = TOTAL.exec(value);
    if (match) totals[match[1]] = Number(match[2]);
  };
  try {
    for (let offset = 0; offset < text.length; offset += XML_CHUNK_CHARS) {
      parser.write(text.slice(offset, offset + XML_CHUNK_CHARS));
    }
    parser.close();
  } catch (error) {
    // SAX can also throw directly while converting an out-of-range entity.
    if (error instanceof InvalidJunitEvidence || error instanceof RangeError) return incomplete;
    throw error;
  }
  return rootSeen && frames.length === 0 ? { complete: true, cases, suites, totals } : incomplete;
}
