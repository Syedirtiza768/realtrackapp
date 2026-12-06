import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { FASHION_NAV } from './fashionNav';

/** `/fashion` has no page of its own: open the first menu page this user may see. */
export default function FashionHomeRedirect() {
  const { permissions } = useAuth();
  const first = FASHION_NAV.find((item) => permissions.includes(item.permission));
  if (first) return <Navigate to={first.path} replace />;
  return (
    <div>
      <h1 className="text-2xl font-semibold">No Fashion pages available</h1>
      <p className="mt-2 text-sm text-slate-500">Your role has Fashion access but no Fashion page permissions. Ask an admin to grant one.</p>
    </div>
  );
}
