import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { RequireOnboarded, RequireOnboardingPending, RequireSession } from '@/app/guards';
import { LandingPage } from '@/features/marketing/LandingPage';
import { SignInPage } from '@/features/auth/SignInPage';
import { SignUpPage } from '@/features/auth/SignUpPage';
import { ForgotPasswordPage } from '@/features/auth/ForgotPasswordPage';
import { ResetPasswordPage } from '@/features/auth/ResetPasswordPage';
import { OAuthCallbackPage } from '@/features/auth/OAuthCallbackPage';
import { GitHubOAuthCallbackPage } from '@/features/auth/GitHubOAuthCallbackPage';
import { InvitePage } from '@/features/invitations/InvitePage';
import { TeamInvitePage } from '@/features/invitations/TeamInvitePage';
import { OnboardingPage } from '@/features/onboarding/OnboardingPage';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { ProjectsPage } from '@/features/projects/ProjectsPage';
import { TeamsPage } from '@/features/teams/TeamsPage';
import { TeamDetailPage } from '@/features/teams/TeamDetailPage';
import { WorkspacePage } from '@/features/workspace/WorkspacePage';
import { AccountPage } from '@/features/account/AccountPage';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { NotFoundPage } from '@/features/marketing/NotFoundPage';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export function App() {
  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/signin" element={<SignInPage />} />
        <Route path="/signup" element={<SignUpPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/auth/callback" element={<OAuthCallbackPage />} />
        <Route path="/auth/github/callback" element={<GitHubOAuthCallbackPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/team-invite/:token" element={<TeamInvitePage />} />

        <Route element={<RequireSession />}>
          <Route element={<RequireOnboardingPending />}>
            <Route path="/onboarding" element={<OnboardingPage />} />
          </Route>
          <Route element={<RequireOnboarded />}>
            <Route path="/app" element={<AppShell />}>
              <Route index element={<DashboardPage />} />
              <Route path="projects" element={<ProjectsPage />} />
              <Route path="projects/:projectId" element={<WorkspacePage />} />
              <Route path="teams" element={<TeamsPage />} />
              <Route path="teams/:teamId" element={<TeamDetailPage />} />
              <Route path="account" element={<AccountPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
          </Route>
        </Route>

        <Route path="/app/*" element={<Navigate to="/app" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}
