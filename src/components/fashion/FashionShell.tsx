import { useEffect, useMemo } from 'react';
import { useAuth } from '../auth/AuthContext';
import VerticalWorkspaceShell from '../layout/VerticalWorkspaceShell';
import { Shirt } from 'lucide-react';
import { FASHION_NAV } from './fashionNav';

export default function FashionShell({ children }: { children: React.ReactNode }) {
  const { permissions, organizations, activeOrganizationId, selectOrganization } = useAuth();
  const navItems = useMemo(
    () => FASHION_NAV.filter((item) => permissions.includes(item.permission)).map(({ permission: _permission, ...item }) => item),
    [permissions],
  );

  useEffect(() => {
    localStorage.setItem('mk_preferred_vertical', 'fashion');
    const fashionOrgs = organizations.filter((item) => item.slug.startsWith('fashion-'));
    if (!fashionOrgs.length) return;
    const preferred = fashionOrgs.find((item) => item.role === 'owner') ?? fashionOrgs[0];
    if (preferred && activeOrganizationId !== preferred.organizationId) {
      selectOrganization(preferred.organizationId);
    }
  }, [organizations, activeOrganizationId, selectOrganization]);

  return (
    <VerticalWorkspaceShell
      title="Omni Core Fashion"
      icon={Shirt}
      identityClassName="bg-pink-500"
      loginPath="/fashion/login"
      navLabel="Fashion navigation"
      navItems={navItems}
    >
      {children}
    </VerticalWorkspaceShell>
  );
}
