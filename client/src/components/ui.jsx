import React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

// Reusable surface card matching Dharti OS light/dark design tokens.
export function Card({ className = "", children }) {
  return <div className={`surface p-4 md:p-5 shadow-sm ${className}`}>{children}</div>;
}

// Consistent button component with accessible focus rings and 40px+ targets.
export function Button({ variant = "primary", size = "md", className = "", ...props }) {
  const styles = {
    primary: "bg-brand-700 hover:bg-brand-600 text-white dark:bg-emerald-600 dark:hover:bg-emerald-500",
    amber: "bg-harvest-600 hover:bg-harvest-700 text-white",
    danger: "bg-red-700 hover:bg-red-800 text-white",
    outline: "surface hover:bg-[var(--surface-muted)] text-[var(--text)]",
    ghost: "hover:bg-[var(--surface-muted)] text-[var(--text)]",
  };
  const sizes = {
    sm: "px-3 py-1.5 text-xs",
    md: "px-4 py-2 text-sm",
    lg: "px-5 py-3 text-base min-h-[48px]",
  };
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed ${styles[variant]} ${sizes[size]} ${className}`}
    />
  );
}

// Semantic status pill with high-contrast colours for light & dark mode.
export function Badge({ tone = "neutral", children, className = "" }) {
  const tones = {
    green: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200",
    amber: "bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200",
    red: "bg-red-100 text-red-900 dark:bg-red-900/50 dark:text-red-200",
    blue: "bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-200",
    neutral: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${tones[tone]} ${className}`}>{children}</span>;
}

// Skeleton shimmer placeholder for responsive loading states.
export function Skeleton({ className = "h-16 w-full" }) {
  return <div className={`animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800 ${className}`} />;
}

// Friendly empty state placeholder with icon and caption.
export function EmptyState({ icon: Icon, title, subtitle }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 text-center text-[var(--text-muted)]">
      {Icon && <Icon className="mb-3 h-10 w-10 opacity-50" />}
      <div className="text-sm font-semibold text-[var(--text)]">{title}</div>
      {subtitle && <p className="mt-1 max-w-sm text-xs">{subtitle}</p>}
    </div>
  );
}

// Radix-based accessible modal dialog for confirmations and intake forms.
export function Modal({ open, onOpenChange, title, children }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm" />
        <Dialog.Content className="surface fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-lg -translate-x-1/2 -translate-y-1/2 p-5 shadow-xl max-h-[90vh] overflow-y-auto">
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="font-display text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="rounded-lg p-1.5 hover:bg-[var(--surface-muted)]" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
