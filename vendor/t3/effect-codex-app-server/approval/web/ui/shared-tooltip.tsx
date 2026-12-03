import { cloneElement, type ReactElement } from "react";

export function SharedTooltipTrigger({ render, label }: {
  render: ReactElement<{ title?: string }>;
  label: string;
}) {
  return cloneElement(render, { title: label });
}
