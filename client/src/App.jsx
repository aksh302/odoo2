import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import Layout from "./components/Layout.jsx";
import { Skeleton } from "./components/ui.jsx";

// Route-level code splitting keeps initial PWA load fast on rural mobile networks.
const LoginPage = lazy(() => import("./pages/LoginPage.jsx"));
const DashboardPage = lazy(() => import("./pages/DashboardPage.jsx"));
const QueuePage = lazy(() => import("./pages/QueuePage.jsx"));
const SchedulerPage = lazy(() => import("./pages/SchedulerPage.jsx"));
const JobsPage = lazy(() => import("./pages/JobsPage.jsx"));
const OperatorPage = lazy(() => import("./pages/OperatorPage.jsx"));
const ToolsPage = lazy(() => import("./pages/ToolsPage.jsx"));
const FleetPage = lazy(() => import("./pages/FleetPage.jsx"));
const BillingPage = lazy(() => import("./pages/BillingPage.jsx"));
const PassportPage = lazy(() => import("./pages/PassportPage.jsx"));
const VerifyPassportPage = lazy(() => import("./pages/VerifyPassportPage.jsx"));
const VerifyPage = lazy(() => import("./pages/VerifyPage.jsx"));
const NotificationsPage = lazy(() => import("./pages/NotificationsPage.jsx"));
const SettingsPage = lazy(() => import("./pages/SettingsPage.jsx"));

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, retry: 1 } },
});

// Root application wiring router, TanStack Query, error boundary, and toast notifications.
export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Suspense fallback={<div className="p-6"><Skeleton className="h-64" /></div>}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/verify/passport" element={<div className="min-h-screen p-6"><VerifyPassportPage /></div>} />
              <Route
                path="/*"
                element={
                  <Layout>
                    <Routes>
                      <Route path="/" element={<DashboardPage />} />
                      <Route path="/queue" element={<QueuePage />} />
                      <Route path="/scheduler" element={<SchedulerPage />} />
                      <Route path="/jobs" element={<JobsPage />} />
                      <Route path="/operator" element={<OperatorPage />} />
                      <Route path="/tools" element={<ToolsPage />} />
                      <Route path="/fleet" element={<FleetPage />} />
                      <Route path="/billing" element={<BillingPage />} />
                      <Route path="/passport" element={<PassportPage />} />
                      <Route path="/verify" element={<VerifyPage />} />
                      <Route path="/notifications" element={<NotificationsPage />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </Layout>
                }
              />
            </Routes>
          </Suspense>
        </BrowserRouter>
        <Toaster richColors position="top-right" />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
