import type { ReactNode } from "react";
export function AdminHeader({
  title,
  description,
  eyebrow,
  actions,
}: {
  title: string;
  description: string;
  /** Optional scope eyebrow above the title (e.g. "Admin · All owners") so a
   *  governance surface that reuses owner-list primitives still reads unmistakably
   *  as the admin, cross-owner view. */
  eyebrow?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="font-display text-2xl leading-tight tracking-[var(--display-tracking)] text-fg">
            {title}
          </h1>
          {eyebrow && <span className="text-xs text-subtle">{eyebrow}</span>}
        </div>
        <p className="mt-1 text-sm text-muted">{description}</p>
      </div>
      {actions}
    </header>
  );
}
