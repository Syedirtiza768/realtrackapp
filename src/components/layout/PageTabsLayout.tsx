import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { usePermissions } from '../../hooks/usePermissions';

export type PageTab = {
  to: string;
  label: string;
  /** One line under the tabs: what this page is for. */
  hint: string;
  permission: string;
  icon: LucideIcon;
};

/**
 * Tab bar that groups related pages which keep their own URLs (Phase 3,
 * docs/audits/2026-12-19-phase3-plan.md). Shows only tabs the user may open,
 * marks the current one, and repeats its hint. Used for "Add products" and for
 * Catalog / Workbench.
 */
export default function PageTabsLayout({
  title,
  tabs,
  aside,
  children,
}: {
  title: string;
  tabs: readonly PageTab[];
  /** Optional link or note on the right of the tab bar. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const { has } = usePermissions();
  const allowed = tabs.filter((tab) => has(tab.permission));
  const active = allowed.find((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">{title}</p>
            <nav aria-label={title} className="mt-1 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              {allowed.map((tab) => {
                const isActive = tab === active;
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${
                      isActive
                        ? 'bg-white font-medium text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-100'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    <tab.icon size={14} aria-hidden="true" />
                    {tab.label}
                  </Link>
                );
              })}
            </nav>
          </div>
          {aside}
        </div>
        {active && <p className="text-xs text-slate-500 dark:text-slate-400">{active.hint}</p>}
      </div>
      {children}
    </div>
  );
}
