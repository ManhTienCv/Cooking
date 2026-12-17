import React, { Suspense, useLayoutEffect } from 'react';
import { safeLazy as lazy } from './lib/safeLazy';
import { Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Toaster } from 'react-hot-toast';

import Layout from './components/Layout';
import KitchenCookLayout from './components/shop/KitchenCookLayout';
import ErrorBoundary from './components/common/ErrorBoundary';
import ServerStatusBanner from './components/ui/ServerStatusBanner';
import { CartProvider } from './contexts/CartContext';
import { scrollWindowToTop } from './lib/scroll';
import { useTheme } from './hooks/useTheme';
import { syncPageMeta } from './lib/pageTitle';

const Home = lazy(() => import('./pages/Home'));
const About = lazy(() => import('./pages/About'));
const Recipes = lazy(() => import('./pages/Recipes'));
const FridgeSearch = lazy(() => import('./pages/Recipes/FridgeSearch'));
const RecipeDetail = lazy(() => import('./pages/Recipes/Detail'));
const Blog = lazy(() => import('./pages/Blog'));
const BlogDetail = lazy(() => import('./pages/Blog/Detail'));
const Health = lazy(() => import('./pages/Health'));
const HealthDetail = lazy(() => import('./pages/Health/Detail'));
const Profile = lazy(() => import('./pages/Profile'));
const AdminLogin = lazy(() => import('./pages/Admin/Login'));
const AdminLayout = lazy(() => import('./pages/Admin/Layout'));
const DashboardTab = lazy(() => import('./pages/Admin/tabs/DashboardTab'));
const ApprovalsTab = lazy(() => import('./pages/Admin/tabs/ApprovalsTab'));
const UsersTab = lazy(() => import('./pages/Admin/tabs/UsersTab'));
const RecipesTab = lazy(() => import('./pages/Admin/tabs/RecipesTab'));
const BlogsTab = lazy(() => import('./pages/Admin/tabs/BlogsTab'));
const FeedbackTab = lazy(() => import('./pages/Admin/tabs/FeedbackTab'));
const CommentsTab = lazy(() => import('./pages/Admin/tabs/CommentsTab'));
const CategoriesTab = lazy(() => import('./pages/Admin/tabs/CategoriesTab'));
const MarketProductsTab = lazy(() => import('./pages/Admin/tabs/MarketProductsTab'));
const MarketOrdersTab = lazy(() => import('./pages/Admin/tabs/MarketOrdersTab'));
const AdminMessagesTab = lazy(() => import('./pages/Admin/tabs/AdminMessagesTab'));

/* Marketplace / KitchenCook */
const Shop = lazy(() => import('./pages/Shop'));
const ShopProducts = lazy(() => import('./pages/Shop/Products'));
const ProductDetail = lazy(() => import('./pages/Shop/Detail'));
const CartPage = lazy(() => import('./pages/Shop/Cart'));
const Checkout = lazy(() => import('./pages/Shop/Checkout'));
const OrderSuccess = lazy(() => import('./pages/Shop/OrderSuccess'));
const OrdersPage = lazy(() => import('./pages/Shop/Orders'));
const OrderDetailPage = lazy(() => import('./pages/Shop/OrderDetail'));
const AccountPage = lazy(() => import('./pages/Shop/Account'));
const Messages = lazy(() => import('./pages/Messages'));
const PublicProfile = lazy(() => import('./pages/Creator/PublicProfile'));

const EASE_PAGE = [0.22, 1, 0.36, 1] as const;
const TOAST_OPTIONS = { duration: 1800 };
const TOASTER_CONTAINER_STYLE: React.CSSProperties = { zIndex: 99999 };

function PageFallback() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center">
      <div className="w-10 h-10 rounded-full border-4 border-slate-200 dark:border-slate-700 border-t-slate-900 dark:border-t-white animate-spin" />
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isKitchenCookRoute =
    location.pathname === '/shop' ||
    location.pathname.startsWith('/shop/') ||
    location.pathname === '/cart' ||
    location.pathname === '/checkout' ||
    location.pathname === '/order-success' ||
    location.pathname === '/orders' ||
    location.pathname.startsWith('/orders/') ||
    location.pathname === '/account' ||
    location.pathname.startsWith('/account/');

  const reduceMotion = useReducedMotion();
  useTheme(); // Initialize theme globally

  /* Cuộn về đầu và đồng bộ Document Title + Favicon theo phân hệ & trang */
  useLayoutEffect(() => {
    scrollWindowToTop();
    syncPageMeta(location.pathname);
  }, [location.pathname]);

  /* Quản lý tập trung tỷ lệ -10% cho toàn bộ /admin/* (kể cả /admin/login) trên Desktop */
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('admin-compact', isAdminRoute);
    return () => {
      document.documentElement.classList.remove('admin-compact');
    };
  }, [isAdminRoute]);

  // 1. Không gian Quản Trị Hệ Thống (Admin Portal)
  if (isAdminRoute) {
    return (
      <ErrorBoundary>
        <Toaster position="top-right" toastOptions={TOAST_OPTIONS} containerStyle={TOASTER_CONTAINER_STYLE} />
        <ServerStatusBanner />
        <Suspense fallback={<PageFallback />}>
          <Routes location={location}>
            <Route path="/admin/login" element={<AdminLogin />} />
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<Navigate to="/admin/dashboard" replace />} />
              <Route path="dashboard" element={<DashboardTab />} />
              <Route path="approvals" element={<ApprovalsTab />} />
              <Route path="users" element={<UsersTab />} />
              <Route path="recipes" element={<RecipesTab />} />
              <Route path="blogs" element={<BlogsTab />} />
              <Route path="comments" element={<CommentsTab />} />
              <Route path="categories" element={<CategoriesTab />} />
              <Route path="feedback" element={<FeedbackTab />} />
              <Route path="market-products" element={<MarketProductsTab />} />
              <Route path="market-orders" element={<MarketOrdersTab />} />
              <Route path="messages" element={<AdminMessagesTab />} />
              <Route path="*" element={<Navigate to="/admin/dashboard" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </ErrorBoundary>
    );
  }

  const enterDur = reduceMotion ? 0.12 : 0.56;
  const exitDur = reduceMotion ? 0.1 : 0.44;

  // 2. Không gian Cửa Hàng Độc Lập KitchenCook (European Cookware Store)
  if (isKitchenCookRoute) {
    return (
      <ErrorBoundary>
        <CartProvider>
          <Toaster position="top-right" toastOptions={TOAST_OPTIONS} containerStyle={TOASTER_CONTAINER_STYLE} />
          <ServerStatusBanner />
          <KitchenCookLayout>
          <div className="grid min-w-0 overflow-x-clip [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:col-end-2 [&>*]:w-full [&>*]:min-w-0 isolate">
            <AnimatePresence mode="sync" initial={false}>
              <motion.div
                key={location.pathname}
                role="presentation"
                className="motion-page-root min-w-0 overflow-x-clip"
                initial={
                  reduceMotion ? { opacity: 0 } : { opacity: 0, y: 22, scale: 0.992 }
                }
                animate={
                  reduceMotion
                    ? { opacity: 1 }
                    : {
                        opacity: 1,
                        y: 0,
                        scale: 1,
                        transition: { duration: enterDur, ease: EASE_PAGE },
                      }
                }
                exit={
                  reduceMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        y: -14,
                        scale: 0.99,
                        transition: { duration: exitDur, ease: EASE_PAGE },
                      }
                }
                style={{
                  willChange: reduceMotion ? 'opacity' : 'opacity, transform',
                }}
              >
                <Suspense fallback={<PageFallback />}>
                  <Routes location={location}>
                    <Route path="/shop" element={<Shop />} />
                    <Route path="/shop/products" element={<ShopProducts />} />
                    <Route path="/shop/:slug" element={<ProductDetail />} />
                    <Route path="/cart" element={<CartPage />} />
                    <Route path="/checkout" element={<Checkout />} />
                    <Route path="/order-success" element={<OrderSuccess />} />
                    <Route path="/orders" element={<OrdersPage />} />
                    <Route path="/orders/:id" element={<OrderDetailPage />} />
                    <Route path="/account" element={<AccountPage />} />
                    <Route path="*" element={<Navigate to="/shop" replace />} />
                  </Routes>
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </div>
        </KitchenCookLayout>
      </CartProvider>
    </ErrorBoundary>
  );
}

  // 3. Không gian Cổng Công Thức & Cộng Đồng CookingBoy
  return (
    <ErrorBoundary>
      <CartProvider>
        <Layout>
        <Toaster position="top-right" toastOptions={TOAST_OPTIONS} containerStyle={TOASTER_CONTAINER_STYLE} />
        <ServerStatusBanner />
        <div className="grid min-w-0 overflow-x-clip [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:col-end-2 [&>*]:w-full [&>*]:min-w-0 isolate">
          <AnimatePresence mode="sync" initial={false}>
            <motion.div
              key={location.pathname}
              role="presentation"
              className="motion-page-root min-w-0 overflow-x-clip"
              initial={
                reduceMotion ? { opacity: 0 } : { opacity: 0, y: 22, scale: 0.992 }
              }
              animate={
                reduceMotion
                  ? { opacity: 1 }
                  : {
                      opacity: 1,
                      y: 0,
                      scale: 1,
                      transition: { duration: enterDur, ease: EASE_PAGE },
                    }
              }
              exit={
                reduceMotion
                  ? { opacity: 0 }
                  : {
                      opacity: 0,
                      y: -14,
                      scale: 0.99,
                      transition: { duration: exitDur, ease: EASE_PAGE },
                    }
              }
              style={{
                willChange: reduceMotion ? 'opacity' : 'opacity, transform',
              }}
            >
              <Suspense fallback={<PageFallback />}>
                <Routes location={location}>
                  <Route path="/" element={<Home />} />
                  <Route path="/about" element={<About />} />
                  <Route path="/recipes" element={<Recipes />} />
                  <Route path="/recipes/fridge" element={<FridgeSearch />} />
                  <Route path="/recipes/detail/:id" element={<RecipeDetail />} />
                  <Route path="/blog" element={<Blog />} />
                  <Route path="/blog/detail/:id" element={<BlogDetail />} />
                  <Route path="/health" element={<Health />} />
                  <Route path="/health/detail/:id" element={<HealthDetail />} />
                  <Route path="/profile" element={<Profile />} />
                  <Route path="/messages" element={<Messages />} />
                  <Route path="/creator/:id" element={<PublicProfile />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </div>
      </Layout>
    </CartProvider>
  </ErrorBoundary>
  );
}
