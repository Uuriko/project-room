import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { ReviewView } from "./ReviewView.tsx";

const revision = "0123456789abcdef0123456789abcdef01234567";
const patch = [
  "diff --git a/src/quantity.ts b/src/quantity.ts",
  "--- a/src/quantity.ts",
  "+++ b/src/quantity.ts",
  "@@ -1,3 +1,3 @@",
  " export function parse(input) {",
  "-  return Number(input);",
  "+  return input.trim() ? Number(input) : null;",
  " }",
].join("\n");

function render(change = patch) {
  return renderToStaticMarkup(
    <ReviewView revision={revision} files={[{ path: "src/quantity.ts", patch: change }]}
      onRequestChanges={() => {}} onAccept={() => {}} />,
  );
}

it("renders an exact revision and separately addressable old and new Git lines", () => {
  const markup = render();
  expect(markup).toContain(revision);
  expect(markup).toContain('aria-label="Comment on removed line 2 in src/quantity.ts"');
  expect(markup).toContain('aria-label="Comment on added line 2 in src/quantity.ts"');
  expect(markup).toContain("return Number(input);");
  expect(markup).toContain("return input.trim() ? Number(input) : null;");
  expect(markup).toContain('disabled="">Request changes');
  expect(markup).toContain('>Accept revision');
});

it("displays text fallback and offers no invented anchors for unsupported evidence", () => {
  const markup = render("Diff is unavailable");
  expect(markup).toContain("Line comments are unavailable");
  expect(markup).toContain("Diff is unavailable");
  expect(markup).not.toContain("Comment on added line");
});
