// One loader per route chunk. Kept in a table so a chunk can be fetched before
// React renders it: main.jsx calls preloadRoute() at boot, so the page's code
// downloads while the session and profile load instead of after them, and the
// sidebar calls it on hover so a click rarely waits for a download.
export const loaders = {
  LoginPage: () => import('../pages/auth/LoginPage'),
  RegisterPage: () => import('../pages/auth/RegisterPage'),
  OnboardingPage: () => import('../pages/auth/OnboardingPage'),
  ForgotPasswordPage: () => import('../pages/auth/ForgotPasswordPage'),
  ResetPasswordPage: () => import('../pages/auth/ResetPasswordPage'),
  VerifyEmailPage: () => import('../pages/auth/VerifyEmailPage'),
  AcceptInvitePage: () => import('../pages/auth/AcceptInvitePage'),
  AuthFacebookCallbackPage: () => import('../pages/auth/AuthFacebookCallbackPage'),
  UserLayout: () => import('../components/layout/UserLayout'),
  AdminLayout: () => import('../components/layout/AdminLayout'),
  DashboardPage: () => import('../pages/user/Dashboard'),
  WhatsAppPage: () => import('../pages/user/WhatsApp'),
  InstagramPage: () => import('../pages/user/Instagram'),
  CallLogsPage: () => import('../pages/user/CallLogs'),
  ContactsPage: () => import('../pages/user/Contacts'),
  TagsPage: () => import('../pages/user/Tags'),
  AudiencesPage: () => import('../pages/user/Audiences'),
  AutomationsPage: () => import('../pages/user/Automations'),
  AutomationBuilderPage: () => import('../pages/user/AutomationBuilder'),
  SupportTicketsPage: () => import('../pages/user/SupportTickets'),
  SettingsPage: () => import('../pages/user/Settings'),
  IntegrationsPage: () => import('../pages/user/Integrations'),
  FreeAssessmentPage: () => import('../pages/user/FreeAssessment'),
  CommentsPage: () => import('../pages/user/Comments'),
  BroadcastsPage: () => import('../pages/user/Broadcasts'),
  BroadcastComposerPage: () => import('../pages/user/BroadcastComposer'),
  BroadcastDetailPage: () => import('../pages/user/BroadcastDetail'),
  MetaAdsPage: () => import('../pages/user/MetaAds'),
  SocialPage: () => import('../pages/user/Social'),
  WhatsAppTemplatesPage: () => import('../pages/user/WhatsAppTemplates'),
  WhatsAppTemplateComposerPage: () => import('../pages/user/WhatsAppTemplateComposer'),
  AdminDashboardPage: () => import('../pages/admin/AdminDashboard'),
  PrivacyPolicyPage: () => import('../pages/legal/PrivacyPolicy'),
  TermsOfServicePage: () => import('../pages/legal/TermsOfService'),
  DataDeletionPage: () => import('../pages/legal/DataDeletion'),
  HomePage: () => import('../pages/marketing/HomePage'),
  FeaturesPage: () => import('../pages/marketing/FeaturesPage'),
  PricingPage: () => import('../pages/marketing/PricingPage'),
  AboutPage: () => import('../pages/marketing/AboutPage'),
  ContactPage: () => import('../pages/marketing/ContactPage'),
};

// Path -> the chunks that route renders. Order: most specific first.
export const ROUTE_CHUNKS = [
  [/^\/automations\/[^/]+/, ['UserLayout', 'AutomationBuilderPage']],
  [/^\/broadcasts\/new/, ['UserLayout', 'BroadcastComposerPage']],
  [/^\/broadcasts\/[^/]+/, ['UserLayout', 'BroadcastDetailPage']],
  [/^\/templates\/new/, ['UserLayout', 'WhatsAppTemplateComposerPage']],
  [/^\/dashboard/, ['UserLayout', 'DashboardPage']],
  [/^\/whatsapp/, ['UserLayout', 'WhatsAppPage']],
  [/^\/instagram/, ['UserLayout', 'InstagramPage']],
  [/^\/comments/, ['UserLayout', 'CommentsPage']],
  [/^\/call-logs/, ['UserLayout', 'CallLogsPage']],
  [/^\/contacts/, ['UserLayout', 'ContactsPage']],
  [/^\/tags/, ['UserLayout', 'TagsPage']],
  [/^\/audiences/, ['UserLayout', 'AudiencesPage']],
  [/^\/automations/, ['UserLayout', 'AutomationsPage']],
  [/^\/broadcasts/, ['UserLayout', 'BroadcastsPage']],
  [/^\/templates/, ['UserLayout', 'WhatsAppTemplatesPage']],
  [/^\/meta-ads/, ['UserLayout', 'MetaAdsPage']],
  [/^\/social/, ['UserLayout', 'SocialPage']],
  [/^\/support-tickets/, ['UserLayout', 'SupportTicketsPage']],
  [/^\/free-assessment/, ['UserLayout', 'FreeAssessmentPage']],
  [/^\/integrations/, ['UserLayout', 'IntegrationsPage']],
  [/^\/settings/, ['UserLayout', 'SettingsPage']],
  [/^\/onboarding/, ['OnboardingPage']],
  [/^\/admin/, ['AdminLayout', 'AdminDashboardPage']],
  [/^\/login/, ['LoginPage']],
  [/^\/register/, ['RegisterPage']],
];

/**
 * Start downloading the chunks for `pathname` now. Browsers fetch a module once,
 * so React.lazy later resolves from the same request. Best-effort: a failed
 * preload is ignored and the normal lazy load retries it on render.
 */
export function preloadRoute(pathname) {
  const hit = ROUTE_CHUNKS.find(([re]) => re.test(pathname || ''));
  if (!hit) return;
  for (const key of hit[1]) loaders[key]().catch(() => {});
}
