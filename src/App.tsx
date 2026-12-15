import type { ReactNode } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Bell, Car, ClipboardList, FileSpreadsheet, FileText, Gauge, MessageSquareText, Package, PackageMinus, Settings as Cog, Undo2, Wrench } from 'lucide-react';
import { useAuth } from './auth';
import { homePath, type Role } from './types';
import Shell, { type NavItem } from './components/Shell';
import Login from './pages/Login';
import Placeholder from './pages/Placeholder';
import Stock from './pages/Stock';
import StockImport from './pages/admin/StockImport';
import Reports from './pages/admin/Reports';
import System from './pages/admin/System';
import Inbox from './pages/Inbox';
import InboxItem from './pages/InboxItem';
import Issue from './pages/Issue';
import Returns from './pages/Returns';
import PushBridge from './components/PushBridge';
import Settings from './pages/Settings';
import Orders from './pages/admin/Orders';
import TechOrders from './pages/TechOrders';
import TechOrder from './pages/TechOrder';
import Trips from './pages/admin/Trips';
import Feedback from './pages/admin/Feedback';
import MyTrips from './pages/driver/MyTrips';
import TechTrips from './pages/TechTrips';
import ClientFeedback from './pages/ClientFeedback';

const adminNav: NavItem[] = [
  { to: '/admin', label: 'الأوامر', icon: ClipboardList, end: true },
  { to: '/admin/stock', label: 'المخزن', icon: Package },
  { to: '/admin/stock/import', label: 'استيراد أرصدة', icon: FileSpreadsheet },
  { to: '/admin/issue', label: 'صرف', icon: PackageMinus },
  { to: '/admin/returns', label: 'المرتجعات', icon: Undo2 },
  { to: '/admin/trips', label: 'المشاوير', icon: Car },
  { to: '/admin/feedback', label: 'آراء العملاء', icon: MessageSquareText },
  { to: '/admin/reports', label: 'التقارير', icon: FileText },
  { to: '/admin/system', label: 'النظام', icon: Gauge },
  { to: '/tech', label: 'أوامري (كفني)', icon: Wrench },
  { to: '/admin/inbox', label: 'التنبيهات', icon: Bell },
  { to: '/admin/settings', label: 'الإعدادات', icon: Cog },
];
const techNav: NavItem[] = [
  { to: '/tech', label: 'أوامري', icon: Wrench, end: true },
  { to: '/tech/trips', label: 'المشاوير', icon: Car },
  { to: '/tech/inbox', label: 'التنبيهات', icon: Bell },
  { to: '/tech/settings', label: 'الإعدادات', icon: Cog },
];
const driverNav: NavItem[] = [
  { to: '/driver', label: 'مشاويري', icon: Car, end: true },
  { to: '/driver/inbox', label: 'التنبيهات', icon: Bell },
  { to: '/driver/settings', label: 'الإعدادات', icon: Cog },
];
const storeNav: NavItem[] = [
  { to: '/store', label: 'المخزن', icon: Package, end: true },
  { to: '/store/issue', label: 'صرف', icon: PackageMinus },
  { to: '/store/returns', label: 'المرتجعات', icon: Undo2 },
  { to: '/store/inbox', label: 'التنبيهات', icon: Bell },
  { to: '/store/settings', label: 'الإعدادات', icon: Cog },
];

// المرتجعات بتظهر لمدير المخزن بس (STOCK_MANAGER_EMAIL) في قايمة الإداري
function AdminShell() {
  const { isStockManager } = useAuth();
  // المرتجعات واستيراد الأرصدة لمدير المخزن بس
  const managerOnly = ['/admin/returns', '/admin/stock/import'];
  return <Shell nav={isStockManager ? adminNav : adminNav.filter((n) => !managerOnly.includes(n.to))} />;
}

// الإداري اللي متسند له أوامر شغل بيفتح نفس شاشات الفني، ومعاه زرار الرجوع للوحة الإدارة
function TechShell() {
  const { profile } = useAuth();
  return <Shell nav={profile?.role === 'admin' ? [{ to: '/admin', label: 'لوحة الإدارة', icon: ClipboardList }, ...techNav] : techNav} />;
}

function Splash() {
  return (
    <div className="flex min-h-screen items-center justify-center text-fg/70">جاري التحميل...</div>
  );
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { session, profile, loading } = useAuth();
  if (loading) return <Splash />;
  if (!session || !profile) return <Navigate to="/login" replace />;
  if (!roles.includes(profile.role)) return <Navigate to={homePath(profile.role)} replace />;
  return <>{children}</>;
}

function Home() {
  const { session, profile, loading } = useAuth();
  if (loading) return <Splash />;
  if (!session || !profile) return <Navigate to="/login" replace />;
  return <Navigate to={homePath(profile.role)} replace />;
}

export default function App() {
  return (
    <HashRouter>
      <PushBridge />
      <Routes>
        <Route path="/login" element={<Login />} />
        {/* public page opened from the QR code on the technician's phone — no login */}
        <Route path="/f/:token" element={<ClientFeedback />} />
        <Route path="/" element={<Home />} />

        <Route
          path="/admin"
          element={
            <RequireRole roles={['admin']}>
              <AdminShell />
            </RequireRole>
          }
        >
          <Route index element={<Orders />} />
          <Route path="stock" element={<Stock />} />
          <Route path="stock/import" element={<StockImport />} />
          <Route path="issue" element={<Issue />} />
          <Route path="returns" element={<Returns />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="inbox/:nid" element={<InboxItem />} />
          <Route path="settings" element={<Settings />} />
          <Route path="reports" element={<Reports />} />
          <Route path="system" element={<System />} />
          <Route path="trips" element={<Trips />} />
          <Route path="feedback" element={<Feedback />} />
        </Route>

        <Route
          path="/tech"
          element={
            <RequireRole roles={['technician', 'admin']}>
              <TechShell />
            </RequireRole>
          }
        >
          <Route index element={<TechOrders />} />
          <Route path="trips" element={<TechTrips />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="inbox/:nid" element={<InboxItem />} />
          <Route path="settings" element={<Settings />} />
          <Route path=":id" element={<TechOrder />} />
        </Route>

        <Route
          path="/driver"
          element={
            <RequireRole roles={['driver']}>
              <Shell nav={driverNav} />
            </RequireRole>
          }
        >
          <Route index element={<MyTrips />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="inbox/:nid" element={<InboxItem />} />
          <Route path="settings" element={<Settings />} />
        </Route>

        <Route
          path="/store"
          element={
            <RequireRole roles={['storekeeper', 'admin']}>
              <Shell nav={storeNav} />
            </RequireRole>
          }
        >
          <Route index element={<Stock />} />
          <Route path="returns" element={<Returns />} />
          <Route path="issue" element={<Issue />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="inbox/:nid" element={<InboxItem />} />
          <Route path="settings" element={<Settings />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}
