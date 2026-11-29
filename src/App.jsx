import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { SessionExpiredModal } from './components/auth/SessionExpiredModal';
import { PublicLayout } from './components/layout/PublicLayout';
import { useAuth } from './hooks/useAuth';
import { Skeleton } from './components/ui/skeleton';
import { loaders } from './lib/routeChunks';

function lazyPage(key, exportName) {
  return lazy(() => loaders[key]().then((m) => ({ default: m[exportName] })));
}

const LoginPage = lazyPage('LoginPage', 'LoginPage');
const RegisterPage = lazyPage('RegisterPage', 'RegisterPage');
const OnboardingPage = lazyPage('OnboardingPage', 'OnboardingPage');
const ForgotPasswordPage = lazyPage('ForgotPasswordPage', 'ForgotPasswordPage');
const ResetPasswordPage = lazyPage('ResetPasswordPage', 'ResetPasswordPage');
const VerifyEmailPage = lazyPage('VerifyEmailPage', 'VerifyEmailPage');
const AcceptInvitePage = lazyPage('AcceptInvitePage', 'AcceptInvitePage');
const AuthFacebookCallbackPage = lazyPage('AuthFacebookCallbackPage', 'AuthFacebookCallbackPage');
const UserLayout = lazyPage('UserLayout', 'UserLayout');
const AdminLayout = lazyPage('AdminLayout', 'AdminLayout');
const DashboardPage = lazyPage('DashboardPage', 'DashboardPage');
const WhatsAppPage = lazyPage('WhatsAppPage', 'WhatsAppPage');
const InstagramPage = lazyPage('InstagramPage', 'InstagramPage');
const CallLogsPage = lazyPage('CallLogsPage', 'CallLogsPage');
const ContactsPage = lazyPage('ContactsPage', 'ContactsPage');
const TagsPage = lazyPage('TagsPage', 'TagsPage');
const AudiencesPage = lazyPage('AudiencesPage', 'AudiencesPage');
const AutomationsPage = lazyPage('AutomationsPage', 'AutomationsPage');
const AutomationBuilderPage = lazyPage('AutomationBuilderPage', 'AutomationBuilderPage');
const SupportTicketsPage = lazyPage('SupportTicketsPage', 'SupportTicketsPage');
const SettingsPage = lazyPage('SettingsPage', 'SettingsPage');
const IntegrationsPage = lazyPage('IntegrationsPage', 'IntegrationsPage');
const FreeAssessmentPage = lazyPage('FreeAssessmentPage', 'FreeAssessmentPage');
const CommentsPage = lazyPage('CommentsPage', 'CommentsPage');
const BroadcastsPage = lazyPage('BroadcastsPage', 'BroadcastsPage');
const BroadcastComposerPage = lazyPage('BroadcastComposerPage', 'BroadcastComposerPage');
const BroadcastDetailPage = lazyPage('BroadcastDetailPage', 'BroadcastDetailPage');
const MetaAdsPage = lazyPage('MetaAdsPage', 'MetaAdsPage');
const SocialPage = lazyPage('SocialPage', 'SocialPage');
const WhatsAppTemplatesPage = lazyPage('WhatsAppTemplatesPage', 'WhatsAppTemplatesPage');
const WhatsAppTemplateComposerPage = lazyPage('WhatsAppTemplateComposerPage', 'WhatsAppTemplateComposerPage');
const AdminDashboardPage = lazyPage('AdminDashboardPage', 'AdminDashboardPage');
const PrivacyPolicyPage = lazyPage('PrivacyPolicyPage', 'PrivacyPolicyPage');
const TermsOfServicePage = lazyPage('TermsOfServicePage', 'TermsOfServicePage');
const DataDeletionPage = lazyPage('DataDeletionPage', 'DataDeletionPage');
const HomePage = lazyPage('HomePage', 'HomePage');
const FeaturesPage = lazyPage('FeaturesPage', 'FeaturesPage');
const PricingPage = lazyPage('PricingPage', 'PricingPage');
const AboutPage = lazyPage('AboutPage', 'AboutPage');
const ContactPage = lazyPage('ContactPage', 'ContactPage');

function PageLoader() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="space-y-3 w-full max-w-md px-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    </div>
  );
}

function RootRedirect() {
  const { status, session, profile } = useAuth();
  if (status === 'idle' || status === 'loading')
    return (
      <div className="p-6">
        <Skeleton className="h-6 w-48" />
      </div>
    );
  if (!session) return <HomePage />;
  if (profile?.role === 'admin') return <Navigate to="/admin" replace />;
  return <Navigate to="/dashboard" replace />;
}

export default function App() {
  return (
    <>
      <SessionExpiredModal />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Public marketing pages wrapped in PublicLayout */}
          <Route element={<PublicLayout />}>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/features" element={<FeaturesPage />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/contact" element={<ContactPage />} />
          </Route>

          {/* Auth pages */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/accept-invite" element={<AcceptInvitePage />} />
          <Route path="/auth/facebook/callback" element={<AuthFacebookCallbackPage />} />

          {/* Legal pages */}
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsOfServicePage />} />
          <Route path="/data-deletion" element={<DataDeletionPage />} />

          {/* Onboarding */}
          <Route
            path="/onboarding"
            element={
              <ProtectedRoute requiredRole="user">
                <OnboardingPage />
              </ProtectedRoute>
            }
          />

          {/* Authenticated app */}
          <Route
            element={
              <ProtectedRoute requiredRole="user">
                <UserLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/whatsapp" element={<WhatsAppPage />} />
            <Route path="/instagram" element={<InstagramPage />} />
            <Route path="/comments" element={<CommentsPage />} />
            <Route path="/call-logs" element={<CallLogsPage />} />
            <Route path="/contacts" element={<ContactsPage />} />
            <Route path="/tags" element={<TagsPage />} />
            <Route path="/audiences" element={<AudiencesPage />} />
            <Route path="/automations" element={<AutomationsPage />} />
            <Route path="/automations/:id" element={<AutomationBuilderPage />} />
            <Route path="/broadcasts" element={<BroadcastsPage />} />
            <Route path="/broadcasts/new" element={<BroadcastComposerPage />} />
            <Route path="/templates" element={<WhatsAppTemplatesPage />} />
            <Route path="/templates/new" element={<WhatsAppTemplateComposerPage />} />
            {/* Templates used to live under Broadcasts; keep existing links working. */}
            <Route path="/broadcasts/templates" element={<Navigate to="/templates" replace />} />
            <Route path="/broadcasts/templates/new" element={<Navigate to="/templates/new" replace />} />
            <Route path="/broadcasts/:id" element={<BroadcastDetailPage />} />
            <Route path="/meta-ads" element={<MetaAdsPage />} />
            <Route path="/social" element={<SocialPage />} />
            <Route path="/support-tickets" element={<SupportTicketsPage />} />
            <Route path="/free-assessment" element={<FreeAssessmentPage />} />
            <Route path="/integrations" element={<IntegrationsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>

          {/* Admin */}
          <Route
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/admin" element={<AdminDashboardPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
