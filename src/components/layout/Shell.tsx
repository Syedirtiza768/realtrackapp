import React, { useState, useCallback, useEffect, useMemo } from "react";
import {
  LayoutDashboard,
  PlusCircle,
  Database,
  Settings,
  Bell,
  Menu,
  X,
  ScrollText,
  Cpu,
  Eye,
  Car,
  Filter,
  ShoppingBag,
  ShoppingCart,
  HardDrive,
  Warehouse,
  SearchCode,
  PackageSearch,
  Store,
  BarChart3,
  MessageCircle,
  Bot,
  Tag,
  Users,
  UsersRound,
  ShieldCheck,
  Palette,
  ChevronDown,
} from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchWithAuth } from "../../lib/authApi";
import { useAuth } from "../auth/AuthContext";
import { useBranding } from "../../contexts/BrandingContext";
import { usePermissions } from "../../hooks/usePermissions";
import { toProxyUrl } from "../../lib/imageUrl";
import WorkspaceSwitcher from "../auth/WorkspaceSwitcher";

type NavItem = {
  icon: typeof LayoutDashboard;
  label: string;
  path: string;
  permission?: string;
  /** Key in the role sidebar config (SIDEBAR_MODULE_PERMISSIONS); unchanged when items move between groups. */
  moduleKey?: string;
  /**
   * One menu entry for several pages (e.g. "Add products"): it shows when any
   * of them is allowed, links to the first allowed one, and is active on all of
   * them. When set, path/permission/moduleKey above are ignored.
   */
  alternatives?: { path: string; permission?: string; moduleKey?: string }[];
  /** Path is outside /auto-parts (another workspace or portal); link to it as-is. */
  absolute?: boolean;
};

type NavGroup = {
  id: string;
  /** Omitted for the first group (Dashboard), which has no heading. */
  label?: string;
  /** Collapsible groups start closed unless the current page is in them. */
  collapsible?: boolean;
  items: NavItem[];
};

/*
 * Auto Parts navigation, grouped by job (2026-12-19, Phase 1 of
 * docs/audits/2026-12-19-app-coherence-audit.md). Paths and module keys are
 * unchanged, so role sidebar configs keep working. The Fitment page
 * (/auto-parts/fitment) is left out of the menu because it opens without a
 * listing and cannot load anything; its route still works.
 */
const NAV_GROUPS: NavGroup[] = [
  {
    id: "home",
    items: [
      { icon: LayoutDashboard, label: "Dashboard", path: "/", permission: "dashboard.view", moduleKey: "" },
      { icon: BarChart3, label: "Store performance", path: "/store-overview", permission: "dashboard.view", moduleKey: "store-overview" },
    ],
  },
  {
    id: "products",
    label: "Products",
    items: [
      // Catalog and the Inventory workbench share one entry and a tab bar (Phase 3 slice 2).
      {
        icon: Database,
        label: "Catalog",
        path: "/catalog",
        alternatives: [
          { path: "/catalog", permission: "catalog.view", moduleKey: "catalog" },
          { path: "/inventory", permission: "inventory.view", moduleKey: "inventory" },
        ],
      },
      // Add Part, Pipeline and CSV Import share one entry and one tab bar (Phase 3 slice 5).
      {
        icon: PlusCircle,
        label: "Add products",
        path: "/listings/new",
        alternatives: [
          { path: "/listings/new", permission: "listings.create", moduleKey: "listings/new" },
          { path: "/pipeline", permission: "pipeline.view", moduleKey: "pipeline" },
          { path: "/catalog/import", permission: "catalog.import", moduleKey: "catalog/import" },
        ],
      },
      // PIM (quality & readiness) and PIM Operations (review & stock) share one entry (Phase 3 slice 6).
      {
        icon: PackageSearch,
        label: "Product data",
        path: "/pim",
        alternatives: [
          { path: "/pim", permission: "pim.view", moduleKey: "pim" },
          { path: "/catalog/pim", permission: "catalog.view", moduleKey: "catalog/pim" },
        ],
      },
    ],
  },
  {
    id: "selling",
    label: "Selling",
    items: [
      { icon: Tag, label: "Published Listings", path: "/published-listings", permission: "published_listings.view", moduleKey: "published-listings" },
      { icon: Store, label: "My Store", path: "/my-store", permission: "pim.claim", moduleKey: "my-store" },
      { icon: ShoppingCart, label: "Orders", path: "/orders", permission: "orders.view", moduleKey: "orders" },
    ],
  },
  {
    id: "stock",
    label: "Warehouse",
    items: [
      // Warehouse stock and the part-number lookup share one entry (Phase 3 slice 6).
      {
        icon: Warehouse,
        label: "Stock",
        path: "/stock",
        alternatives: [
          { path: "/stock", permission: "stock.view", moduleKey: "stock" },
          { path: "/pim-stock", permission: "pim.stock.lookup", moduleKey: "pim-stock" },
        ],
      },
    ],
  },
  {
    id: "tools",
    label: "Tools",
    collapsible: true,
    items: [
      { icon: HardDrive, label: "Image Drive", path: "/image-drive", permission: "image_drive.view", moduleKey: "image-drive" },
      { icon: Car, label: "VIN Lookup", path: "/fitment/vin", permission: "fitment.view", moduleKey: "fitment/vin" },
      { icon: Filter, label: "Motors CSV filters", path: "/catalog/motors-filters", permission: "catalog.view", moduleKey: "catalog/motors-filters" },
      { icon: Eye, label: "eBay Preview", path: "/preview", permission: "listings.view", moduleKey: "preview" },
    ],
  },
  {
    id: "assistants",
    label: "Assistants",
    items: [
      { icon: MessageCircle, label: "WhatsApp assistant", path: "/whatsapp", permission: "whatsapp.view", moduleKey: "whatsapp" },
      // Changes an AI assistant prepared through the MCP connector wait here
      // for the user's approval (page outside the vertical trees).
      { icon: Bot, label: "AI approvals", path: "/ai-approvals", permission: "mcp.write", moduleKey: "ai-approvals", absolute: true },
    ],
  },
  {
    id: "workspaces",
    label: "Other workspaces",
    items: [
      { icon: ShoppingBag, label: "B&I workspace", path: "/business-industrial", permission: "business_industrial.access", moduleKey: "business-industrial", absolute: true },
      { icon: SearchCode, label: "Parts Search", path: "/parts-search", permission: "dashboard.view", moduleKey: "parts-search", absolute: true },
    ],
  },
  {
    id: "admin",
    label: "Admin",
    collapsible: true,
    items: [
      { icon: Settings, label: "Settings", path: "/settings", permission: "settings.view", moduleKey: "settings" },
      { icon: Users, label: "Users", path: "/settings/users", permission: "users.view", moduleKey: "settings/users" },
      { icon: UsersRound, label: "Teams", path: "/settings/teams", permission: "teams.manage", moduleKey: "settings/teams" },
      { icon: ShieldCheck, label: "Permissions", path: "/settings/permissions", permission: "roles.view", moduleKey: "settings/permissions" },
      { icon: Palette, label: "Client settings", path: "/settings/client", permission: "client_settings.view", moduleKey: "settings/client" },
      { icon: ShoppingBag, label: "eBay stores", path: "/settings/integrations/ebay", permission: "ebay.view", moduleKey: "settings/integrations/ebay" },
      { icon: Cpu, label: "AI routing", path: "/settings/ai-routing", permission: "ai.routing.view", moduleKey: "settings/ai-routing" },
      { icon: ScrollText, label: "Audit Trail", path: "/audit", permission: "audit.view", moduleKey: "audit" },
    ],
  },
];

const navTarget = (item: NavItem) =>
  item.absolute ? item.path : item.moduleKey === "" ? "/auto-parts" : `/auto-parts${item.path}`;

const COLLAPSED_KEY = "omni.autoparts.nav.collapsed";

function loadCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/* ── Sidebar content (shared between desktop & mobile drawer) ── */
function SidebarContent({ onNavClick }: { onNavClick?: () => void }) {
  const location = useLocation();
  const { user, logout, sidebarModules } = useAuth();
  const { branding } = useBranding();
  const { has } = usePermissions();
  const navigate = useNavigate();

  const shortLabel = (branding.shortName || branding.appName || "RT")
    .slice(0, 2)
    .toUpperCase();
  const appTitle = branding.appName || "Omni Core";

  const sidebarModuleSet = useMemo(
    () => new Set(sidebarModules),
    [sidebarModules],
  );

  const isVisible = (item: { permission?: string; moduleKey?: string }) => {
    if (item.permission && !has(item.permission)) return false;
    // If sidebarModules is empty (no config), show all items (permissive default)
    if (sidebarModuleSet.size > 0 && !sidebarModuleSet.has(item.moduleKey ?? "")) return false;
    return true;
  };
  // Resolve each entry to what this user sees: a link target plus every target
  // that should mark it active (several for entries with alternatives).
  const resolve = (item: NavItem): (NavItem & { matchTargets: string[] }) | null => {
    if (item.alternatives) {
      const allowed = item.alternatives.filter(isVisible);
      if (allowed.length === 0) return null;
      const first = allowed[0];
      return {
        ...item,
        path: first.path,
        moduleKey: first.moduleKey,
        matchTargets: allowed.map((alt) => navTarget({ ...item, path: alt.path, moduleKey: alt.moduleKey })),
      };
    }
    return isVisible(item) ? { ...item, matchTargets: [navTarget(item)] } : null;
  };
  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.map(resolve).filter((item): item is NavItem & { matchTargets: string[] } => item !== null),
  })).filter((group) => group.items.length > 0);

  // The most specific matching item is active (so /catalog/import lights up
  // "CSV Import", not "Catalog" as well).
  const activeLabel = (() => {
    let bestLength = 0;
    let best = "";
    for (const group of visibleGroups) {
      for (const item of group.items) {
        for (const target of item.matchTargets) {
          const match =
            location.pathname === target ||
            (target !== "/auto-parts" && location.pathname.startsWith(`${target}/`));
          if (match && target.length > bestLength) {
            bestLength = target.length;
            best = item.label;
          }
        }
      }
    }
    return best;
  })();

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);
  // Stores whether each collapsible group is collapsed; clicking an open group collapses it.
  const toggleGroup = (id: string, open: boolean) => {
    setCollapsed((prev) => {
      const next = { ...prev, [id]: open };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        /* storage full or blocked */
      }
      return next;
    });
  };

  const handleLogout = async () => {
    await logout();
    navigate("/auto-parts/login");
  };

  return (
    <>
      <div className="p-4 lg:p-6">
        <h1 className="text-lg lg:text-xl font-bold tracking-tight flex items-center gap-2 text-slate-900 dark:text-slate-100">
          {branding.logoUrl ? (
            <img
              src={toProxyUrl(branding.logoUrl)}
              alt=""
              className="w-8 h-8 rounded-md object-contain shrink-0"
            />
          ) : (
            <div
              className="w-8 h-8 rounded-md flex items-center justify-center font-mono text-sm shrink-0"
              style={{
                backgroundColor: "var(--brand-primary)",
                color: "var(--brand-primary-fg)",
              }}
            >
              {shortLabel}
            </div>
          )}
          <span className="truncate">{appTitle}</span>
        </h1>
      </div>

      <nav aria-label="Auto Parts" className="flex-1 px-3 pb-2 overflow-y-auto">
        {visibleGroups.map((group) => {
          const containsActive = group.items.some((item) => item.label === activeLabel);
          // Collapsible groups start closed; the group of the current page is always open.
          const open = !group.collapsible || containsActive || collapsed[group.id] === false;
          const listId = `nav-group-${group.id}`;
          return (
            <div key={group.id} className={group.label ? "mt-4 first:mt-0" : ""}>
              {group.label &&
                (group.collapsible ? (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id, open)}
                    aria-expanded={open}
                    aria-controls={listId}
                    className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200"
                  >
                    {group.label}
                    <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
                  </button>
                ) : (
                  <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    {group.label}
                  </div>
                ))}
              {open && (
                <div id={listId} className="space-y-0.5">
                  {group.items.map((item) => {
                    const targetPath = navTarget(item);
                    const isActive = item.label === activeLabel;
                    return (
                      <Link
                        key={item.path}
                        to={targetPath}
                        onClick={onNavClick}
                        aria-current={isActive ? "page" : undefined}
                        className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors min-h-[40px] ${
                          isActive
                            ? "text-slate-900 dark:text-slate-100"
                            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800/50"
                        }`}
                        style={
                          isActive
                            ? {
                                backgroundColor: "color-mix(in srgb, var(--brand-primary) 15%, transparent)",
                                color: "var(--brand-primary)",
                                fontWeight: 600,
                              }
                            : undefined
                        }
                      >
                        <item.icon size={18} className="shrink-0" aria-hidden="true" />
                        {item.label}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <WorkspaceSwitcher />
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-slate-300 dark:bg-slate-700 shrink-0 flex items-center justify-center text-xs font-bold text-slate-600 dark:text-slate-300">
            {(user?.name ?? user?.email ?? "?").charAt(0).toUpperCase()}
          </div>
          <div className="text-sm min-w-0 flex-1">
            <div className="font-medium text-slate-700 dark:text-slate-200 truncate">
              {user?.name ?? user?.email ?? "User"}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {user?.roleName ?? user?.roleSlug ?? ""}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="w-full text-left text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 px-2 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800/50"
        >
          Sign out
        </button>
      </div>
    </>
  );
}

/** Header bell: links to Notifications and shows the real unread count. */
function NotificationsBell() {
  const { has } = usePermissions();
  const canView = has("notifications.view");
  const { data } = useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: () => fetchWithAuth<{ count: number }>("/api/notifications/unread-count"),
    enabled: canView,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  if (!canView) return null;
  const count = data?.count ?? 0;
  return (
    <Link
      to="/auto-parts/notifications"
      className="relative p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 transition-colors"
      aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
      title="Notifications"
    >
      <Bell size={20} />
      {count > 0 && (
        <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-semibold leading-[18px] text-center">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Close mobile nav on route change
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  // Close on Escape
  useEffect(() => {
    if (!mobileNavOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [mobileNavOpen]);

  // Prevent background scroll when drawer is open
  useEffect(() => {
    if (mobileNavOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileNavOpen]);

  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);

  return (
    <div className="flex h-[100dvh] bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 overflow-hidden font-sans">
      {/* ── Mobile navigation drawer overlay ──────────── */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" onClick={closeMobileNav}>
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/60 animate-fade-in" />

          {/* Drawer panel */}
          <aside
            className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-white dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 flex flex-col shadow-2xl animate-slide-in-left"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={closeMobileNav}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors z-10"
              aria-label="Close navigation"
            >
              <X size={20} />
            </button>

            <SidebarContent onNavClick={closeMobileNav} />
          </aside>
        </div>
      )}

      {/* ── Desktop persistent sidebar ───────────────── */}
      <aside className="hidden lg:flex w-64 bg-white dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 flex-col shrink-0">
        <SidebarContent />
      </aside>

      {/* ── Main content area ────────────────────────── */}
      <main className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="h-14 sm:h-16 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/50 backdrop-blur-sm flex items-center justify-between px-3 sm:px-4 lg:px-6 sticky top-0 z-30 gap-2 shrink-0">
          {/* Left: hamburger (mobile/tablet) */}
          <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
            <button
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
              aria-label="Open navigation"
            >
              <Menu size={22} />
            </button>
          </div>

          {/* Right: notifications (the old search box, always-on red dot and
              hardcoded "Systems Operational" badge did nothing; removed 2026-12-19) */}
          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            <NotificationsBell />
          </div>
        </header>

        {/* Page content — responsive padding */}
        <div className="flex-1 overflow-auto p-3 sm:p-4 lg:p-6 scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-slate-700 scrollbar-track-transparent">
          {children}
        </div>
      </main>
    </div>
  );
}
