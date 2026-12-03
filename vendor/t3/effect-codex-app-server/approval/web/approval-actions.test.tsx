import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RuntimeRequestId } from "../contracts/index.ts";
import { ComposerPendingApprovalActions } from "./chat/ComposerPendingApprovalActions.tsx";

describe("adopted T3 approval control with Room fixture primitives", () => {
  const options = [{ decision: "accept", label: "Approve" }, { decision: "decline", label: "Decline" }] as const;
  const render = (canRespond: boolean, isResponding: boolean) =>
    renderToStaticMarkup(<ComposerPendingApprovalActions
      requestId={RuntimeRequestId.make("fixture-request")}
      canRespond={canRespond}
      isResponding={isResponding}
      presentation="inline"
      options={options}
      onRespondToApproval={async () => {}}
    />);
  it("renders explicit approval controls and suppresses session-wide options", () => {
    const html = render(true, false);
    expect(html).toContain("Approve");
    expect(html).toContain("Decline");
    expect(html).not.toContain("Always allow this session");
    expect(html).not.toContain("disabled");
  });
  it("disables both actions while no response can be sent", () => {
    expect(render(false, false).match(/disabled/g)).toHaveLength(2);
    expect(render(true, true).match(/disabled/g)).toHaveLength(2);
  });
});
