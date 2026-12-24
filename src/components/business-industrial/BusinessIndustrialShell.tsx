import {
  BarChart3,
  Bot,
  Boxes,
  ClipboardCheck,
  Database,
  Factory,
  ImagePlus,
  LayoutDashboard,
  ShieldAlert,
  Store,
  Upload,
  Users,
  Briefcase,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useAuth } from '../auth/AuthContext';
import VerticalWorkspaceShell, { type VerticalNavItem } from '../layout/VerticalWorkspaceShell';

const NAV: Array<VerticalNavItem & { permission: string }> = [
  { icon: LayoutDashboard, label: 'Overview', path: '/business-industrial', end: true, permission: 'business_industrial.dashboard.view' },
  { icon: BarChart3, label: 'Store performance', path: '/business-industrial/store-overview', permission: 'business_industrial.dashboard.view' },
  {
    icon: Database,
    label: 'Catalog',
    path: '/business-industrial/catalog',
    permission: 'business_industrial.listings.view',
    isActive: (pathname) => pathname === '/business-industrial/catalog' || pathname === '/business-industrial/listings',
  },
  { icon: ImagePlus, label: 'AI image intake', path: '/business-industrial/image-intake', permission: 'business_industrial.import' },
  { icon: Boxes, label: 'Stock', path: '/business-industrial/stock', permission: 'stock.view' },
  { icon: Upload, label: 'Bulk import', path: '/business-industrial/import', permission: 'business_industrial.import' },
  { icon: ClipboardCheck, label: 'Compliance review', path: '/business-industrial/review', permission: 'business_industrial.review' },
  // Everything after a listing is live: orders, returns, buyers, sales, payouts.
  { icon: Briefcase, label: 'Store workspace', path: '/business-industrial/store-workspace', permission: 'business_industrial.stores.view' },
  { icon: Store, label: 'Stores', path: '/business-industrial/stores', permission: 'business_industrial.stores.view' },
  { icon: ShieldAlert, label: 'Incidents', path: '/business-industrial/incidents', permission: 'business_industrial.incidents.view' },
  { icon: Users, label: 'Users', path: '/business-industrial/users', permission: 'business_industrial.users.manage' },
  // AI assistant (MCP) changes waiting for approval; shared page outside this workspace.
  { icon: Bot, label: 'AI approvals', path: '/ai-approvals', permission: 'mcp.write' },
];

export default function BusinessIndustrialShell({ children }: { children: React.ReactNode }) {
  const { permissions, organizations, activeOrganizationId, selectOrganization } = useAuth();
  const navItems = useMemo(
    () => NAV.filter((item) => permissions.includes(item.permission)).map(({ permission: _permission, ...item }) => item),
    [permissions],
  );

  useEffect(() => {
    localStorage.setItem('mk_preferred_vertical', 'business_industrial');
    const biOrgs = organizations.filter((item) => item.slug.startsWith('business-industrial-'));
    if (!biOrgs.length) return;
    const preferred = biOrgs.find((item) => item.role === 'owner') ?? biOrgs[0];
    if (preferred && activeOrganizationId !== preferred.organizationId) {
      selectOrganization(preferred.organizationId);
    }
  }, [organizations, activeOrganizationId, selectOrganization]);

  return (
    <VerticalWorkspaceShell
      title="Omni Core Business & Industrial"
      icon={Factory}
      identityClassName="bg-cyan-600"
      loginPath="/business-industrial/login"
      navLabel="Business and Industrial navigation"
      navItems={navItems}
    >
      {children}
    </VerticalWorkspaceShell>
  );
}
