import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter as Router, Routes, Route, Outlet, Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import Shell from './components/layout/Shell';
import { AuthProvider, useAuth } from './components/auth/AuthContext';
import { BrandingProvider } from './contexts/BrandingContext';
import { QueryProvider } from './lib/queryProvider';
import ProtectedRoute from './components/auth/ProtectedRoute';
import LandingPage from './components/landing/LandingPage';
// Shared tab bar for the three Auto Parts intake pages (Phase 3 slice 5).
import AddProductsLayout from './components/add-products/AddProductsLayout';
// Catalog + Inventory workbench tabs (Phase 3 slice 2).
import ProductsLayout from './components/catalog/ProductsLayout';
// PIM pages and Auto Parts stock pages, each under one menu entry with tabs (Phase 3 slice 6).
import ProductDataLayout from './components/pim/ProductDataLayout';
import AutoPartsStockLayout from './components/stock/AutoPartsStockLayout';

/** Old editor URLs (/auto-parts/listings/:id/edit, /auto-parts/inventory/:id/edit) open the one product editor. */
function RedirectToProductEditor() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={id ? `/auto-parts/catalog/products/${encodeURIComponent(id)}` : '/auto-parts/catalog'} replace />;
}

/** The old eBay publish wizard (retired in Phase 3 slice 4, 2026-12-20) opens
 *  the product editor with the one Publish dialog, keeping a ?storeId= pick. */
function RedirectToPublishDialog() {
  const { productId } = useParams<{ productId: string }>();
  const [search] = useSearchParams();
  if (!productId) return <Navigate to="/auto-parts/catalog" replace />;
  const next = new URLSearchParams({ publish: '1' });
  const storeId = search.get('storeId');
  if (storeId) next.set('storeId', storeId);
  return <Navigate to={`/auto-parts/catalog/products/${encodeURIComponent(productId)}?${next}`} replace />;
}

// Every route screen is a separate chunk so a visit downloads only the code it renders.
// The shell, providers, auth guard and landing page stay in the entry bundle.
const Dashboard = lazy(() => import('./components/dashboard/Dashboard'));
// Per-vertical store performance (each vertical sees only its own stores).
const StoreOverviewPage = lazy(() => import('./components/dashboard/StoreOverviewPage'));
// WhatsApp sales assistant inbox (WATI + Claude Haiku 5.5) — gated on whatsapp.view.
const WhatsAppAssistantPage = lazy(() => import('./components/whatsapp/WhatsAppAssistantPage'));
// AI assistant (MCP) approvals: changes an assistant prepared wait here for the user (backend/src/mcp/mcp-approvals.controller.ts).
const AiApprovalsPage = lazy(() => import('./components/ai-approvals/AiApprovalsPage'));

const RevisionHistory = lazy(() => import('./components/listings/RevisionHistory'));
const SingleListingPipeline = lazy(() => import('./components/listings/SingleListingPipeline'));

// Fitment editor for one listing (?listing=<id>); explains where fitment lives when opened without one.
const FitmentPage = lazy(() => import('./components/fitment/FitmentPage'));

const CatalogManager = lazy(() => import('./components/catalog/CatalogManager'));
const PimCatalogPage = lazy(() => import('./components/catalog/pim/PimCatalogPage'));
const StoreListsPage = lazy(() => import('./components/store-lists/StoreListsPage'));
const StoreInboxPage = lazy(() => import('./components/store-lists/StoreInboxPage'));
const StoreWarehouseOrdersPage = lazy(() => import('./components/store-lists/StoreWarehouseOrdersPage'));
const StoreWorkspacePage = lazy(() => import('./components/store-lists/StoreWorkspacePage'));
const PimStockPage = lazy(() => import('./components/catalog/pim/PimStockPage'));
const CatalogImportDashboard = lazy(() => import('./components/catalog-import/CatalogImportDashboard'));
const CatalogMotorsFiltersPage = lazy(() => import('./components/catalog-import/CatalogMotorsFiltersPage'));
const CatalogProductDetail = lazy(() => import('./components/catalog/CatalogProductDetail'));
const OrdersPage = lazy(() => import('./components/orders/OrdersPage'));
const SettingsPage = lazy(() => import('./components/settings/SettingsPage'));
const EbayQuotaPage = lazy(() => import('./components/settings/EbayQuotaPage'));
const EbayStoresSettingsPage = lazy(() => import('./components/settings/EbayStoresSettingsPage'));
const EbayPolicyMappingPage = lazy(() => import('./components/settings/EbayPolicyMappingPage'));
const EbayStoreDetailPage = lazy(() => import('./components/settings/EbayStoreDetailPage'));
const NotificationsPage = lazy(() => import('./components/notifications/NotificationsPage'));
const SkuDetailPage = lazy(() => import('./components/sku/SkuDetailPage'));
const AuditTrailPage = lazy(() => import('./components/audit/AuditTrailPage'));
const PipelinePage = lazy(() => import('./components/pipeline/PipelinePage'));
const EbayPreviewPage = lazy(() => import('./components/preview/EbayPreviewPage'));
const StockWorkspace = lazy(() => import('./components/stock/StockWorkspace'));
const LoginPage = lazy(() => import('./components/auth/LoginPage'));
const RegisterPage = lazy(() => import('./components/auth/RegisterPage'));
const ForgotPasswordPage = lazy(() => import('./components/auth/ForgotPasswordPage'));
const EbayOAuthCallback = lazy(() => import('./components/channels/EbayOAuthCallback'));
const PrivacyPolicy = lazy(() => import('./components/legal/PrivacyPolicy'));
const VinListingsPage = lazy(() => import('./components/fitment/VinListingsPage'));
const ClientSettingsPage = lazy(() => import('./components/settings/ClientSettingsPage'));
const UsersAdminPage = lazy(() => import('./components/settings/UsersAdminPage'));
const TeamsAdminPage = lazy(() => import('./components/settings/TeamsAdminPage'));
const PermissionsPage = lazy(() => import('./components/settings/PermissionsPage'));
const AiRoutingDashboardPage = lazy(() => import('./components/settings/AiRoutingDashboardPage'));
const PublishedListingsPage = lazy(() => import('./components/published-listings/PublishedListingsPage'));
const PublishedListingDetailPage = lazy(() => import('./components/published-listings/PublishedListingDetailPage'));
const ImageDrivePage = lazy(() => import('./components/image-drive/ImageDrivePage'));
const PhotoListingsPage = lazy(() => import('./components/image-drive/PhotoListingsPage'));
const FashionLoginPage = lazy(() => import('./components/fashion/FashionLoginPage'));
const FashionShell = lazy(() => import('./components/fashion/FashionShell'));
// `/fashion` opens the first Fashion menu page the user may see (Overview hidden 2026-12-06).
const FashionHomeRedirect = lazy(() => import('./components/fashion/FashionHomeRedirect'));
const FashionInsightsPage = lazy(() => import('./components/fashion/FashionInsightsPage'));
const FashionCatalogPage = lazy(() => import('./components/fashion/FashionCatalogPage'));
const FashionImportPage = lazy(() => import('./components/fashion/FashionImportPage'));
const FashionReviewPage = lazy(() => import('./components/fashion/FashionReviewPage'));
const FashionStoresPage = lazy(() => import('./components/fashion/FashionStoresPage'));
const FashionUsersPage = lazy(() => import('./components/fashion/FashionUsersPage'));
const FashionListingEditorPage = lazy(() => import('./components/fashion/FashionListingEditorPage'));
const FashionIncidentsPage = lazy(() => import('./components/fashion/FashionIncidentsPage'));
const FashionSettingsPage = lazy(() => import('./components/fashion/FashionSettingsPage'));
// One change-password page for every workspace; it reads the workspace from the URL.
const ChangePasswordPage = lazy(() => import('./components/auth/ChangePasswordPage'));
const FashionCapturePage = lazy(() => import('./components/fashion/FashionCapturePage'));
const FashionIntakePage = lazy(() => import('./components/fashion/FashionIntakePage'));
const FashionActivityReportPage = lazy(() => import('./components/fashion/FashionActivityReportPage'));
// Fashion "Publish next N" pipeline: batch progress + compliance review queue.
const FashionBatchesPage = lazy(() => import('./components/fashion/batch/FashionBatchesPage'));
const FashionComplianceReviewPage = lazy(() => import('./components/fashion/batch/FashionComplianceReviewPage'));
// Fashion Publish Studio: pick SKUs + one store, Claude check/enrichment, auto-publish, grouped fixes.
const FashionPublishStudioPage = lazy(() => import('./components/fashion/studio/FashionPublishStudioPage'));
const FashionStudioRunPage = lazy(() => import('./components/fashion/studio/FashionStudioRunPage'));
const FashionStudioTrackPage = lazy(() => import('./components/fashion/studio/FashionStudioTrackPage'));
const BusinessIndustrialLoginPage = lazy(() => import('./components/business-industrial/BusinessIndustrialLoginPage'));
const BusinessIndustrialShell = lazy(() => import('./components/business-industrial/BusinessIndustrialShell'));
const BusinessIndustrialDashboardPage = lazy(() => import('./components/business-industrial/BusinessIndustrialDashboardPage'));
const BusinessIndustrialCatalogWorkspacePage = lazy(() => import('./components/business-industrial/BusinessIndustrialCatalogWorkspacePage'));
const BusinessIndustrialListingsPage = lazy(() => import('./components/business-industrial/BusinessIndustrialListingsPage'));
const BusinessIndustrialImportPage = lazy(() => import('./components/business-industrial/BusinessIndustrialImportPage'));
const BusinessIndustrialImageIntakeWorkspacePage = lazy(() => import('./components/business-industrial/BusinessIndustrialImageIntakeWorkspacePage'));
const BusinessIndustrialReviewPage = lazy(() => import('./components/business-industrial/BusinessIndustrialReviewPage'));
const BusinessIndustrialStoresPage = lazy(() => import('./components/business-industrial/BusinessIndustrialStoresPage'));
const BusinessIndustrialIncidentsPage = lazy(() => import('./components/business-industrial/BusinessIndustrialIncidentsPage'));
const BusinessIndustrialUsersPage = lazy(() => import('./components/business-industrial/BusinessIndustrialUsersPage'));
// Product Information Management: product master, eBay readiness, findings, enrichment (backend pim module)
const PimPage = lazy(() => import('./components/pim/PimPage'));
const PartsSearchShell = lazy(() => import('./components/parts-search/PartsSearchShell'));
const PartsSearchHomePage = lazy(() => import('./components/parts-search/PartsSearchHomePage'));
const PartsSearchResultsPage = lazy(() => import('./components/parts-search/PartsSearchResultsPage'));
const PartsSearchPartPage = lazy(() => import('./components/parts-search/PartsSearchPartPage'));
const PartsSearchDemandPage = lazy(() => import('./components/parts-search/PartsSearchDemandPage'));

function RouteFallback() {
    return (
        <div className="flex min-h-[40vh] items-center justify-center text-slate-500 dark:text-slate-400">
            <Loader2 className="h-8 w-8 animate-spin" />
        </div>
    );
}

function AutoPartsRoutes() {
    const { pathname, search, hash } = useLocation();
    const { permissions } = useAuth();
    const duplicatedPrefix = '/auto-parts/auto-parts';
    if (pathname === duplicatedPrefix || pathname.startsWith(`${duplicatedPrefix}/`)) {
        const canonicalPath = pathname.replace(/^\/auto-parts\/auto-parts(?=\/|$)/, '/auto-parts');
        return <Navigate to={`${canonicalPath}${search}${hash}`} replace />;
    }

    const protect = (permission: string, element: ReactNode, mode: 'any' | 'all' = 'any') => (
        <ProtectedRoute permissions={[permission]} mode={mode} loginPath="/auto-parts/login">
            {element}
        </ProtectedRoute>
    );

    return <Suspense fallback={<RouteFallback />}><Routes>
        <Route index element={permissions.includes('dashboard.view')
            ? protect('dashboard.view', <Dashboard />)
            : <Navigate to="/auto-parts/pim-stock" replace />} />
        <Route path="store-overview" element={protect('dashboard.view', <StoreOverviewPage vertical="automotive" />)} />
        <Route path="whatsapp" element={protect('whatsapp.view', <WhatsAppAssistantPage />)} />
        <Route path="listings/new" element={protect('listings.create', <AddProductsLayout><SingleListingPipeline /></AddProductsLayout>)} />
        {/* Phase 3 slice 3e: the old Listing editor and Inventory editor were retired;
            their links open the one product editor (catalog/products/:id accepts a listing
            or catalog product id). */}
        <Route path="listings/:id/edit" element={<RedirectToProductEditor />} />
        <Route path="listings/:id/history" element={protect('listings.view', <RevisionHistory />)} />
        {/* Ingestion, Motors Intel (+ review queue), Automation and Templates were removed on
            2026-12-19 (never used on prod); old links land on the workspace home. */}
        {['ingestion', 'motors/*', 'automation', 'templates'].map((path) => (
            <Route key={path} path={path} element={<Navigate to="/auto-parts" replace />} />
        ))}
        <Route path="fitment" element={protect('fitment.view', <FitmentPage />)} />
        <Route path="fitment/vin" element={protect('fitment.view', <ProductsLayout><VinListingsPage /></ProductsLayout>)} />
        <Route path="catalog" element={protect('catalog.view', <ProductsLayout><CatalogManager /></ProductsLayout>)} />
        {/* PIM catalog intake metadata and offline lookup have separate permissions. */}
        <Route path="catalog/pim" element={protect('catalog.view', <ProductDataLayout><PimCatalogPage /></ProductDataLayout>)} />
        <Route path="pim-stock" element={protect('pim.stock.lookup', <AutoPartsStockLayout><PimStockPage /></AutoPartsStockLayout>)} />
        {/* One list of parts per eBay store, picked from PIM by its team (/api/store-lists). Replaced My Store on 2026-12-21. */}
        <Route path="store-lists" element={protect('pim.claim', <StoreListsPage />)} />
        <Route path="my-store" element={<Navigate to="/auto-parts/store-lists" replace />} />
        <Route path="catalog/import" element={protect('catalog.import', <AddProductsLayout><CatalogImportDashboard /></AddProductsLayout>)} />
        {/* Product information (PIM): /api/pim, gated on pim.view */}
        <Route path="pim" element={protect('pim.view', <ProductDataLayout><PimPage /></ProductDataLayout>)} />
        <Route path="catalog/motors-filters" element={protect('catalog.view', <ProductDataLayout><CatalogMotorsFiltersPage /></ProductDataLayout>)} />
        <Route path="catalog/products/:id" element={protect('catalog.view', <CatalogProductDetail />)} />
        {/* The eBay publish wizard became the product editor's Publish dialog (Phase 3 slice 4). */}
        <Route path="catalog/products/:productId/publish/ebay" element={<RedirectToPublishDialog />} />
        {/* The Inventory workbench became Catalog's Intake view (Phase 3 slice 3f). */}
        <Route path="inventory" element={<Navigate to="/auto-parts/catalog?view=intake" replace />} />
        <Route path="inventory/:id/edit" element={<RedirectToProductEditor />} />
        {/* Warehouse stock (/api/stock) — shared StockWorkspace, also mounted under /fashion and /business-industrial */}
        <Route path="stock" element={protect('stock.view', <AutoPartsStockLayout><StockWorkspace vertical="automotive" /></AutoPartsStockLayout>)} />
        <Route path="published-listings" element={protect('published_listings.view', <PublishedListingsPage />)} />
        <Route path="published-listings/:id" element={protect('published_listings.view', <PublishedListingDetailPage />)} />
        {/* Bulk price / category / status moved into Catalog's bulk bar (Phase 3 slice 1, 2026-12-19). */}
        <Route path="bulk-actions" element={<Navigate to="/auto-parts/catalog" replace />} />
        <Route path="orders" element={protect('orders.view', <OrdersPage />)} />
        <Route path="settings" element={protect('settings.view', <SettingsPage />)} />
        <Route path="settings/client" element={protect('client_settings.view', <ClientSettingsPage />)} />
        <Route path="settings/users" element={protect('users.view', <UsersAdminPage />)} />
        <Route path="settings/teams" element={protect('teams.manage', <TeamsAdminPage />)} />
        <Route path="settings/permissions" element={protect('roles.view', <PermissionsPage />)} />
        <Route path="settings/ai-routing" element={protect('ai.routing.view', <AiRoutingDashboardPage />)} />
        <Route path="settings/integrations/ebay" element={protect('ebay.view', <EbayStoresSettingsPage />)} />
        <Route path="settings/integrations/ebay/:accountId" element={protect('ebay.view', <EbayStoreDetailPage />)} />
        <Route path="settings/integrations/ebay/:accountId/policies" element={protect('ebay.manage', <EbayPolicyMappingPage />)} />
        <Route path="audit" element={protect('audit.view', <AuditTrailPage />)} />
        <Route path="notifications" element={protect('notifications.view', <NotificationsPage />)} />
        <Route path="sku/:id" element={protect('catalog.view', <SkuDetailPage />)} />
        <Route path="pipeline" element={protect('pipeline.view', <AddProductsLayout><PipelinePage /></AddProductsLayout>)} />
        <Route path="image-drive" element={protect('image_drive.view', <ImageDrivePage />)} />
        {/* Photo folders turned into listings by the PC worker (/api/photo-listings) */}
        <Route path="image-drive/listings" element={protect('image_drive.view', <PhotoListingsPage />)} />
        <Route path="ebay-quota" element={protect('ebay.view', <EbayQuotaPage />)} />
        <Route path="preview" element={protect('listings.view', <EbayPreviewPage />)} />
        <Route path="*" element={<div className="p-10 text-center text-slate-500 dark:text-slate-400">Auto Parts page not found</div>} />
    </Routes></Suspense>;
}

function LegacyAutoPartsRedirect() {
    const { pathname, search, hash } = useLocation();
    const roots = ['/listings', '/ingestion', '/fitment', '/catalog', '/inventory', '/published-listings', '/bulk-actions', '/orders', '/settings', '/automation', '/templates', '/audit', '/notifications', '/sku', '/motors', '/pipeline', '/image-drive', '/preview'];
    const legacyAutoRoute = roots.some((root) => pathname === root || pathname.startsWith(`${root}/`));
    if (legacyAutoRoute) {
        return <Navigate to={`/auto-parts${pathname}${search}${hash}`} replace />;
    }
    return <div className="min-h-screen bg-slate-50 p-10 text-center text-slate-600 dark:bg-slate-950 dark:text-slate-300"><h1 className="text-2xl font-semibold text-slate-800 dark:text-slate-100">Page not found</h1><Link to="/" className="mt-4 inline-block text-blue-600 dark:text-blue-400">Return to Omni Core</Link></div>;
}


function App() {
    return (
        <QueryProvider>
        <AuthProvider>
        <BrandingProvider>
        <Router>
            <Suspense fallback={<RouteFallback />}>
            <Routes>
                {/* Omni Core's root is public; protected workspaces remain vertical-specific. */}
                <Route path="/" element={<LandingPage />} />

                {/* Auth routes (no Shell) */}
                <Route path="/login" element={<LoginPage redirectTo="/auto-parts" />} />
                <Route path="/auto-parts/login" element={<LoginPage redirectTo="/auto-parts" />} />
                <Route path="/fashion/login" element={<FashionLoginPage />} />
                <Route path="/fashion/change-password" element={<ProtectedRoute loginPath="/fashion/login"><ChangePasswordPage /></ProtectedRoute>} />
                <Route path="/auto-parts/change-password" element={<ProtectedRoute loginPath="/auto-parts/login"><ChangePasswordPage /></ProtectedRoute>} />
                <Route path="/business-industrial/change-password" element={<ProtectedRoute loginPath="/business-industrial/login"><ChangePasswordPage /></ProtectedRoute>} />
                <Route path="/business-industrial/login" element={<BusinessIndustrialLoginPage />} />
                {/* Parts Search signs in with the Auto Parts check (dashboard.view). */}
                <Route path="/parts-search/login" element={<LoginPage redirectTo="/parts-search" heading="Sign in to Parts Search" />} />
                <Route path="/parts-search/change-password" element={<ProtectedRoute loginPath="/parts-search/login"><ChangePasswordPage /></ProtectedRoute>} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/channels/ebay/callback" element={<EbayOAuthCallback />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                {/* Short link to the WhatsApp assistant, which lives in the Auto Parts workspace. */}
                <Route path="/whatsapp" element={<Navigate to="/auto-parts/whatsapp" replace />} />
                {/* Approve or reject changes an AI assistant prepared (needs mcp.write). Outside any vertical so one link works for every workspace. */}
                <Route path="/ai-approvals" element={<ProtectedRoute permissions={['mcp.write']} loginPath="/login"><AiApprovalsPage /></ProtectedRoute>} />
                <Route path="/ai-approvals/:id" element={<ProtectedRoute permissions={['mcp.write']} loginPath="/login"><AiApprovalsPage /></ProtectedRoute>} />

                {/* Auto Parts owns its complete route tree under one vertical prefix;
                    AutoPartsRoutes also repairs links with a duplicated prefix. */}
                <Route path="/auto-parts/*" element={
                    <ProtectedRoute permissions={['dashboard.view', 'pim.stock.lookup']} loginPath="/auto-parts/login">
                        <Shell><AutoPartsRoutes /></Shell>
                    </ProtectedRoute>
                } />


                {/* Parts Search portal: PartsBazar360 universal search. A sibling of the
                    workspaces, not part of /auto-parts, but gated on the same permission
                    (dashboard.view) so exactly the Auto Parts users can open it. */}
                <Route path="/parts-search" element={
                    <ProtectedRoute permissions={['dashboard.view']} loginPath="/parts-search/login">
                        <PartsSearchShell><Suspense fallback={<RouteFallback />}><Outlet /></Suspense></PartsSearchShell>
                    </ProtectedRoute>
                }>
                    <Route index element={<PartsSearchHomePage />} />
                    <Route path="results" element={<PartsSearchResultsPage />} />
                    <Route path="parts/:id" element={<PartsSearchPartPage />} />
                    <Route path="demand" element={<PartsSearchDemandPage />} />
                    <Route path="*" element={<div className="p-10 text-center text-slate-500 dark:text-slate-400"><h1 className="text-2xl font-semibold text-slate-800 dark:text-slate-100">Parts Search page not found</h1><Link to="/parts-search" className="mt-4 inline-block text-sky-600 dark:text-sky-400">Return to search</Link></div>} />
                </Route>

                {/* Fashion routes use a separate shell and permission boundary. */}
                <Route path="/fashion" element={
                    <ProtectedRoute permissions={['fashion.access']} loginPath="/fashion/login">
                        <FashionShell><Suspense fallback={<RouteFallback />}><Outlet /></Suspense></FashionShell>
                    </ProtectedRoute>
                }>
                   <Route index element={<FashionHomeRedirect />} />
                    {/* Store performance is hidden for Fashion (2026-12-06); old links go to the Fashion home. */}
                    <Route path="store-overview" element={<Navigate to="/fashion" replace />} />
                    {/* Sales insights: 3Dsellers baseline + live eBay sync (backend fashion-insights module) */}
                    <Route path="insights" element={<ProtectedRoute permissions={['fashion.dashboard.view']} loginPath="/fashion/login"><FashionInsightsPage /></ProtectedRoute>} />
                   <Route path="listings/new" element={<ProtectedRoute permissions={['fashion.listings.create']} loginPath="/fashion/login"><FashionListingEditorPage /></ProtectedRoute>} />
                    {/* Quick capture: phone-first photo slots, batch SKU, measurement chart, background identification */}
                    <Route path="capture" element={<ProtectedRoute permissions={['fashion.listings.create']} loginPath="/fashion/login"><FashionCapturePage /></ProtectedRoute>} />
                    {/* Intake history: paginated capture log with batch/status filters */}
                    <Route path="intake" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionIntakePage /></ProtectedRoute>} />
                    {/* Activity report: item provenance, processing/review filters, and publication targets */}
                    <Route path="reports" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionActivityReportPage /></ProtectedRoute>} />
                    <Route path="stock" element={<ProtectedRoute permissions={['stock.view']} loginPath="/fashion/login"><StockWorkspace vertical="fashion" /></ProtectedRoute>} />
                    <Route path="catalog" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionCatalogPage /></ProtectedRoute>} />
                    <Route path="listings" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionCatalogPage /></ProtectedRoute>} />
                   <Route path="listings/:id" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionListingEditorPage /></ProtectedRoute>} />
                    <Route path="listings/:id/edit" element={<ProtectedRoute permissions={['fashion.listings.update']} loginPath="/fashion/login"><FashionListingEditorPage /></ProtectedRoute>} />
                    <Route path="import" element={<ProtectedRoute permissions={['fashion.import']} loginPath="/fashion/login"><FashionImportPage /></ProtectedRoute>} />
                    <Route path="review" element={<ProtectedRoute permissions={['fashion.review']} loginPath="/fashion/login"><FashionReviewPage /></ProtectedRoute>} />
                    <Route path="batches" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionBatchesPage /></ProtectedRoute>} />
                    <Route path="batches/:id" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionBatchesPage /></ProtectedRoute>} />
                    <Route path="compliance-review" element={<ProtectedRoute permissions={['fashion.authenticity.review']} loginPath="/fashion/login"><FashionComplianceReviewPage /></ProtectedRoute>} />
                    <Route path="publish-studio" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionPublishStudioPage /></ProtectedRoute>} />
                    <Route path="publish-studio/runs/:id" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionStudioRunPage /></ProtectedRoute>} />
                    {/* Batch tracking: a Studio run followed to the end across every later run, plus publish to other stores. */}
                    <Route path="publish-studio/runs/:id/track" element={<ProtectedRoute permissions={['fashion.listings.view']} loginPath="/fashion/login"><FashionStudioTrackPage /></ProtectedRoute>} />
                    <Route path="stores" element={<ProtectedRoute permissions={['fashion.stores.view']} loginPath="/fashion/login"><FashionStoresPage /></ProtectedRoute>} />
                    {/* Buyer questions of every Fashion store in one list (docs/product/store-inbox.md). */}
                    <Route path="inbox" element={<ProtectedRoute permissions={['fashion.stores.view']} loginPath="/fashion/login"><StoreInboxPage /></ProtectedRoute>} />
                    {/* New orders on the warehouses' Google Sheets, tracking back to eBay (docs/product/warehouse-orders.md). */}
                    <Route path="warehouse-orders" element={<ProtectedRoute permissions={['fashion.stores.view']} loginPath="/fashion/login"><StoreWarehouseOrdersPage /></ProtectedRoute>} />
                    {/* Live listings, orders, returns, messages, offers, feedback, sales and payouts of each store (docs/product/store-workspace.md). */}
                    <Route path="store-workspace" element={<ProtectedRoute permissions={['fashion.stores.view']} loginPath="/fashion/login"><StoreWorkspacePage workspace="fashion" /></ProtectedRoute>} />
                    <Route path="users" element={<ProtectedRoute permissions={['fashion.users.manage']} loginPath="/fashion/login"><FashionUsersPage /></ProtectedRoute>} />
                    <Route path="incidents" element={<ProtectedRoute permissions={['fashion.incidents.manage']} loginPath="/fashion/login"><FashionIncidentsPage /></ProtectedRoute>} />
                    <Route path="settings" element={<ProtectedRoute permissions={['fashion.settings.manage']} loginPath="/fashion/login"><FashionSettingsPage /></ProtectedRoute>} />
                    <Route path="*" element={<div><h1 className="text-2xl font-semibold">Fashion page not found</h1><Link to="/fashion" className="mt-4 inline-block text-pink-600">Return to Fashion home</Link></div>} />
                </Route>

                {/* Business & Industrial uses a dedicated Outlet-based route tree so every
                    child screen renders inside its shell at the vertical URL. */}
                <Route path="/business-industrial" element={
                    <ProtectedRoute permissions={['business_industrial.access']} loginPath="/business-industrial/login">
                        <BusinessIndustrialShell><Suspense fallback={<RouteFallback />}><Outlet /></Suspense></BusinessIndustrialShell>
                    </ProtectedRoute>
                }>
                   <Route index element={<ProtectedRoute permissions={['business_industrial.dashboard.view']} loginPath="/business-industrial/login"><BusinessIndustrialDashboardPage /></ProtectedRoute>} />
                    <Route path="store-overview" element={<ProtectedRoute permissions={['business_industrial.dashboard.view']} loginPath="/business-industrial/login"><StoreOverviewPage vertical="business_industrial" /></ProtectedRoute>} />
                    <Route path="catalog" element={<ProtectedRoute permissions={['business_industrial.listings.view']} loginPath="/business-industrial/login"><BusinessIndustrialCatalogWorkspacePage /></ProtectedRoute>} />
                    <Route path="listings" element={<ProtectedRoute permissions={['business_industrial.listings.view']} loginPath="/business-industrial/login"><BusinessIndustrialCatalogWorkspacePage /></ProtectedRoute>} />
                   <Route path="listings/editor" element={<ProtectedRoute permissions={['business_industrial.listings.view']} loginPath="/business-industrial/login"><BusinessIndustrialListingsPage /></ProtectedRoute>} />
                    <Route path="image-intake" element={<ProtectedRoute permissions={['business_industrial.import']} loginPath="/business-industrial/login"><BusinessIndustrialImageIntakeWorkspacePage /></ProtectedRoute>} />
                    <Route path="import" element={<ProtectedRoute permissions={['business_industrial.import']} loginPath="/business-industrial/login"><BusinessIndustrialImportPage /></ProtectedRoute>} />
                    <Route path="review" element={<ProtectedRoute permissions={['business_industrial.review']} loginPath="/business-industrial/login"><BusinessIndustrialReviewPage /></ProtectedRoute>} />
                    <Route path="stock" element={<ProtectedRoute permissions={['stock.view']} loginPath="/business-industrial/login"><StockWorkspace vertical="business_industrial" /></ProtectedRoute>} />
                    <Route path="stores" element={<ProtectedRoute permissions={['business_industrial.stores.view']} loginPath="/business-industrial/login"><BusinessIndustrialStoresPage /></ProtectedRoute>} />
                    <Route path="store-workspace" element={<ProtectedRoute permissions={['business_industrial.stores.view']} loginPath="/business-industrial/login"><StoreWorkspacePage workspace="business-industrial" /></ProtectedRoute>} />
                    <Route path="incidents" element={<ProtectedRoute permissions={['business_industrial.incidents.view']} loginPath="/business-industrial/login"><BusinessIndustrialIncidentsPage /></ProtectedRoute>} />
                    <Route path="users" element={<ProtectedRoute permissions={['business_industrial.users.manage']} loginPath="/business-industrial/login"><BusinessIndustrialUsersPage /></ProtectedRoute>} />
                    <Route path="*" element={<div><h1 className="text-2xl font-semibold">Business &amp; Industrial page not found</h1><Link to="/business-industrial" className="mt-4 inline-block" style={{ color: 'var(--brand-primary)' }}>Return to overview</Link></div>} />
                </Route>
                <Route path="*" element={<LegacyAutoPartsRedirect />} />
            </Routes>
            </Suspense>
        </Router>
        </BrandingProvider>
        </AuthProvider>
        </QueryProvider>
    )
}

export default App
