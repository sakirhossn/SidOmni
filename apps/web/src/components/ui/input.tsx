import React, { useId } from 'react';

interface InputFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
}

export function InputField({
  label,
  error,
  hint,
  id,
  className = '',
  ...props
}: InputFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="text-[12px] font-medium text-[var(--color-foreground)]"
      >
        {label}
      </label>
      <input
        id={inputId}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
        className={`min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border bg-[var(--color-surface)] px-3 py-2 text-[14px] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)] transition-colors duration-150 ${
          error ? 'border-[var(--color-error)]' : 'border-[var(--color-border)]'
        } ${className}`}
        {...props}
      />
      {hint && !error && (
        <p id={hintId} className="text-[12px] text-[var(--color-muted-foreground)]">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-[12px] font-medium text-[var(--color-error)]">
          {error}
        </p>
      )}
    </div>
  );
}
