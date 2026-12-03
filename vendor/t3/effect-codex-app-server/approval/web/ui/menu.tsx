import { type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";

export function Menu({ children }: ComponentPropsWithoutRef<"details">) {
  return <details>{children}</details>;
}

export function MenuTrigger({ children, disabled, render }: {
  children: ReactNode;
  disabled: boolean;
  render: ReactElement<{ "aria-label"?: string }>;
}) {
  return disabled ? <span aria-disabled="true">{children}</span>
    : <summary aria-label={render.props["aria-label"]}>{children}</summary>;
}

export function MenuPopup({ side, align, width, ...node }: ComponentPropsWithoutRef<"div"> & {
  side?: string;
  align?: string;
  width?: string;
}) {
  return <div data-side={side} data-align={align} data-width={width} {...node} />;
}

export function MenuItem(props: ComponentPropsWithoutRef<"button">) {
  return <button type="button" {...props} />;
}
