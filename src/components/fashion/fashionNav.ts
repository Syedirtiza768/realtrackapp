import {
  Camera,
  BarChart3,
  ClipboardCheck,
  History,
  MessageCircle,
  PackagePlus,
  Settings,
  ShieldAlert,
  Store,
  Upload,
  Users,
  Warehouse,
  Boxes,
  Rocket,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Bot,
  Briefcase,
  Truck,
} from 'lucide-react';
import type { VerticalNavItem } from '../layout/VerticalWorkspaceShell';

/**
 * Fashion workspace navigation, in menu order. `/fashion` opens the first item
 * the user may see (FashionHomeRedirect). Overview and Store performance were
 * taken out of the Fashion menu on 2026-12-06 at the owner's request.
 * StoreOverviewPage is still used by the other verticals; the unused
 * FashionDashboardPage was deleted on 2026-12-19.
 */
export const FASHION_NAV: Array<VerticalNavItem & { permission: string }> = [
  { icon: TrendingUp, label: 'Sales insights', path: '/fashion/insights', permission: 'fashion.dashboard.view' },
  {
    icon: Warehouse,
    label: 'Catalog',
    path: '/fashion/catalog',
    permission: 'fashion.listings.view',
    isActive: (pathname) => pathname === '/fashion/catalog' || pathname === '/fashion/listings',
  },
  { icon: Camera, label: 'Quick capture', path: '/fashion/capture', permission: 'fashion.listings.create' },
  { icon: PackagePlus, label: 'Add Item', path: '/fashion/listings/new', permission: 'fashion.listings.create' },
  { icon: History, label: 'Intake history', path: '/fashion/intake', permission: 'fashion.listings.view' },
  { icon: BarChart3, label: 'Activity report', path: '/fashion/reports', permission: 'fashion.listings.view' },
  { icon: Boxes, label: 'Stock', path: '/fashion/stock', permission: 'stock.view' },
  { icon: Upload, label: 'Bulk import', path: '/fashion/import', permission: 'fashion.import' },
  { icon: ClipboardCheck, label: 'Authenticity review', path: '/fashion/review', permission: 'fashion.review' },
  { icon: Sparkles, label: 'Publish Studio', path: '/fashion/publish-studio', permission: 'fashion.listings.view' },
  { icon: Rocket, label: 'Publish batches', path: '/fashion/batches', permission: 'fashion.listings.view' },
  { icon: ShieldCheck, label: 'Compliance review', path: '/fashion/compliance-review', permission: 'fashion.authenticity.review' },
  // Buyer questions of every store in one list, with reply drafts by Claude.
  { icon: MessageCircle, label: 'Inbox', path: '/fashion/inbox', permission: 'fashion.stores.view' },
  // New orders on the warehouses' Google Sheets, tracking back to eBay.
  { icon: Truck, label: 'Warehouse orders', path: '/fashion/warehouse-orders', permission: 'fashion.stores.view' },
  // Everything after a listing is live: orders, returns, buyers, sales, payouts.
  { icon: Briefcase, label: 'Store workspace', path: '/fashion/store-workspace', permission: 'fashion.stores.view' },
  { icon: Store, label: 'Stores', path: '/fashion/stores', permission: 'fashion.stores.view' },
  { icon: ShieldAlert, label: 'Incidents', path: '/fashion/incidents', permission: 'fashion.incidents.manage' },
  { icon: Users, label: 'Users', path: '/fashion/users', permission: 'fashion.users.manage' },
  { icon: Settings, label: 'Settings', path: '/fashion/settings', permission: 'fashion.settings.manage' },
  // AI assistant (MCP) changes waiting for approval; shared page outside /fashion.
  { icon: Bot, label: 'AI approvals', path: '/ai-approvals', permission: 'mcp.write' },
];
