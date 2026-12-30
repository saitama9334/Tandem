import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { FolderKanban, LayoutDashboard, LogOut, Menu, Settings, UserRound, UsersRound, X } from 'lucide-react';
import { useAuth } from '@/features/auth/AuthProvider';
import { Avatar, Logo, Spinner } from '@/components/ui';
import { cn } from '@/lib/cn';
import './layout.css';

const primaryNav = [
  { to: '/app', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/app/projects', label: 'Projects', icon: FolderKanban, end: false },
  { to: '/app/teams', label: 'Teams', icon: UsersRound, end: false },
];

const accountNav = [
  { to: '/app/account', label: 'Account', icon: UserRound, end: false },
  { to: '/app/settings', label: 'Settings', icon: Settings, end: false },
];

/** Responsive application frame used by every signed-in screen. */
export function AppShell() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setDrawerOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  if (!user) {
    return (
      <div className="app-loading">
        <Spinner size={22} label="Loading session" />
      </div>
    );
  }

  const workspaceName = user.onboarding.workspaceName || 'My workspace';

  async function handleSignOut() {
    await signOut();
    navigate('/', { replace: true });
  }

  return (
    <div className={cn('shell', drawerOpen && 'shell--drawer-open')}>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <aside className="shell__sidebar" id="app-sidebar" aria-label="Application navigation">
        <div className="shell__brand">
          <NavLink to="/app" aria-label="Tandem home">
            <Logo size="sm" />
          </NavLink>
          <button
            type="button"
            className="ui-icon-btn shell__close"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <div className="shell__workspace" title={workspaceName}>
          <span className="shell__workspace-label">Workspace</span>
          <span className="shell__workspace-name">{workspaceName}</span>
        </div>

        <nav className="shell__nav" aria-label="Main">
          <p className="shell__nav-heading">Workspace</p>
          <ul>
            {primaryNav.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => cn('shell__link', isActive && 'is-active')}
                >
                  <item.icon size={17} strokeWidth={1.9} aria-hidden="true" />
                  <span className="shell__link-label">{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>

          <p className="shell__nav-heading">Account</p>
          <ul>
            {accountNav.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => cn('shell__link', isActive && 'is-active')}
                >
                  <item.icon size={17} strokeWidth={1.9} aria-hidden="true" />
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="shell__foot">
          <div className="shell__user">
            <Avatar name={user.name} size="md" />
            <div className="shell__user-text">
              <span className="shell__user-name">{user.name}</span>
              <span className="shell__user-mail">{user.email}</span>
            </div>
          </div>
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm ui-btn--block" onClick={handleSignOut}>
            <LogOut size={15} aria-hidden="true" />
            <span className="ui-btn__label">Sign out</span>
          </button>
        </div>
      </aside>

      <button
        type="button"
        className="shell__scrim"
        aria-label="Close navigation"
        tabIndex={drawerOpen ? 0 : -1}
        onClick={() => setDrawerOpen(false)}
      />

      <div className="shell__column">
        <header className="shell__topbar">
          <div className="shell__topbar-left">
            <button
              type="button"
              className="ui-icon-btn shell__menu"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              aria-controls="app-sidebar"
              aria-expanded={drawerOpen}
            >
              <Menu size={19} />
            </button>
            <span className="shell__crumb">{workspaceName}</span>
          </div>
          <div className="shell__topbar-right">
            <NavLink to="/app/account" className="shell__topbar-user" aria-label="Open account settings">
              <Avatar name={user.name} size="sm" />
            </NavLink>
          </div>
        </header>

        <main className="shell__main" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
