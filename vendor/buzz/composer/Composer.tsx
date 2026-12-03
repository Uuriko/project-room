import { useId, type ComponentProps, type FormEventHandler, type ReactNode } from "react";
import "./composer.css";

export type ComposerProps = {
  value: string;
  onValueChange: (value: string, event: Parameters<NonNullable<ComponentProps<"textarea">["onChange"]>>[0]) => void;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  label?: string;
  placeholder?: string;
  tools?: ReactNode;
  trailingTool?: ReactNode;
  context?: ReactNode;
  status?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  sendDisabled?: boolean;
  submitLabel?: string;
  submitText?: string;
  editorDecoration?: ReactNode;
  textareaProps?: Pick<ComponentProps<"textarea">, "onKeyDown" | "aria-describedby" | "readOnly" | "name" |
    "onSelect" | "onBlur" | "onCompositionStart" | "onPaste" | "aria-controls" | "aria-activedescendant" | "aria-autocomplete">;
  sending?: boolean;
  rows?: number;
};

/**
 * The shared visual frame for drafting and sending a message.
 *
 * Product capabilities own rich-text editing, mentions, attachments and
 * delivery. Composer owns their stable arrangement and the send affordance.
 */
export function Composer({
  value,
  onValueChange,
  onSubmit,
  label = "Message",
  placeholder = "Send a message",
  tools,
  trailingTool,
  context,
  status,
  error,
  disabled = false,
  sendDisabled = false,
  submitLabel = "Send message",
  submitText,
  editorDecoration,
  textareaProps,
  sending = false,
  rows = 1,
}: ComposerProps) {
  const inputId = useId();
  const unavailable = disabled || sending;
  const submissionUnavailable = sendDisabled || unavailable || !value.trim();
  const input = (
    <textarea
      {...textareaProps}
      id={inputId}
      className="buzz-composer-input"
      rows={rows}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      readOnly={sending || textareaProps?.readOnly}
      onChange={(event) => onValueChange(event.target.value, event)}
    />
  );

  return (
    <form
      className="buzz-composer"
      data-composer-surface=""
      aria-label={label}
      aria-busy={sending || undefined}
      data-disabled={disabled || undefined}
      data-error={error ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (submissionUnavailable) {
          return;
        }
        onSubmit?.(event);
      }}
    >
      <label className="buzz-composer-label" htmlFor={inputId}>
        {label}
      </label>
      {editorDecoration ? <div className="buzz-composer-editor">{editorDecoration}{input}</div> : input}
      {context ? <div className="buzz-composer-context">{context}</div> : null}
      <div className="buzz-composer-actions">
        <div className="buzz-composer-tools">{tools}</div>
        {trailingTool}
        <button
          className="buzz-composer-send"
          type="submit"
          disabled={submissionUnavailable}
          aria-label={sending ? "Sending message" : submitLabel}
          aria-busy={sending || undefined}
          title={sending ? undefined : submitLabel}
          data-loading={sending || undefined}
        >
          {submitText && !sending ? submitText : <svg className={sending ? "buzz-composer-spinner" : undefined} viewBox="0 0 24 24"
            fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {sending ? <path d="M12 3a9 9 0 1 0 9 9" /> : (
              <>
                <path d="M12 5l0 14" />
                <path d="M18 11l-6 -6" />
                <path d="M6 11l6 -6" />
              </>
            )}
          </svg>}
        </button>
      </div>
      {status ? (
        <div className="buzz-composer-status" role="status">
          {status}
        </div>
      ) : null}
      {error ? (
        <div className="buzz-composer-error" role="alert">
          {error}
        </div>
      ) : null}
    </form>
  );
}
