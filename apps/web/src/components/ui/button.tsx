import React from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'destructive' | 'ghost';
type ButtonSize = 'sm' | 'md' | 'icon';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] border border-transparent',
  secondary:
    'bg-[var(--color-surface-secondary)] text-[var(--color-foreground)] hover:opacity-90 border border-[var(--color-border)]',
  outline:
    'bg-transparent text-[var(--color-foreground)] hover:bg-[var(--color-surface-secondary)] border border-[var(--color-border)]',
  destructive:
    'bg-[var(--color-error)] text-white hover:opacity-90 border border-transparent',
  ghost:
    'bg-transparent text-[var(--color-foreground)] hover:bg-[var(--color-surface-secondary)] border border-transparent',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] sm:min-h-[32px] px-3 text-[13px]',
  md: 'min-h-[44px] sm:min-h-[38px] px-4 text-[14px]',
  icon: 'min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] p-2 justify-center',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center gap-2 rounded-[8px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50 cursor-pointer ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    />
  );
}
