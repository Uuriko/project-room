import type { ComponentPropsWithoutRef } from "react";

type ButtonProps = ComponentPropsWithoutRef<"button"> & {
  size?: string;
  variant?: string;
  tone?: string;
};

export function Button({ size, variant, tone, ...button }: ButtonProps) {
  return <button type="button" data-size={size} data-tone={tone ?? variant} {...button} />;
}

export const InlineButton = Button;
