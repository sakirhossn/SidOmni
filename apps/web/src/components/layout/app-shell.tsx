'use client';

import {
  ArrowLeftRight,
  BarChart3,
  Barcode,
  Bell,
  Boxes,
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  FolderTree,
  Globe,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Store,
  Tag,
  Truck,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import React, { useEffect, useRef, useState } from 'react';
import { SidOmniLogo } from '../brand/sidomni-logo';
import { ThemeToggle, type ThemeMode } from '../theme/theme-toggle';
import { StatusIndicator } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { OfflineBanner } from '../ui/states';
import { apiFetch } from '@/lib/api-client';
import { formatBreadcrumbSegment, formatStatusLabel } from '@/lib/presentation';

interface NavItem {
  href: string;
  label: string;
  group: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}

const NAV_ITEMS: NavItem[] = [
  { href: '/overview', label: 'Overview', group: 'Workspace', Icon: LayoutDashboard },
  { href: '/orders', label: 'Orders', group: 'Orders', Icon: ShoppingCart },
  { href: '/orders/returns', label: 'Returns & RTO', group: 'Orders', Icon: RotateCcw },
  { href: '/pos', label: 'Point of Sale', group: 'Orders', Icon: Store },
  { href: '/orders/customers', label: 'Customers', group: 'Orders', Icon: Users },
  { href: '/catalogue', label: 'Products', group: 'Catalogue', Icon: Package },
  { href: '/catalogue/categories', label: 'Categories', group: 'Catalogue', Icon: FolderTree },
  { href: '/catalogue/brands', label: 'Brands', group: 'Catalogue', Icon: Tag },
  { href: '/catalogue/barcodes', label: 'Barcode Labels', group: 'Catalogue', Icon: Barcode },
  { href: '/inventory', label: 'Inventory', group: 'Inventory', Icon: Boxes },
  { href: '/inventory/movements', label: 'Stock Movements', group: 'Inventory', Icon: ClipboardList },
  { href: '/inventory/adjustments', label: 'Adjustments', group: 'Inventory', Icon: SlidersHorizontal },
  { href: '/inventory/transfers', label: 'Transfers', group: 'Inventory', Icon: ArrowLeftRight },
  { href: '/locations', label: 'Locations', group: 'Operations', Icon: MapPin },
  { href: '/wms', label: 'Warehouse (WMS)', group: 'Operations', Icon: Warehouse },
  { href: '/purchasing', label: 'Purchasing', group: 'Operations', Icon: Truck },
  { href: '/channels', label: 'Sales Channels', group: 'Operations', Icon: Globe },
  { href: '/imports', label: 'Import & Export', group: 'Operations', Icon: FileSpreadsheet },
  { href: '/finance', label: 'Finance & GST', group: 'Finance', Icon: IndianRupee },
  { href: '/analytics', label: 'Analytics', group: 'Finance', Icon: BarChart3 },
  { href: '/settings', label: 'Settings', group: 'Administration', Icon: Settings },
  { href: '/settings/security', label: 'Security & MFA', group: 'Administration', Icon: ShieldCheck },
  { href: '/settings/roles', label: 'Roles & Access', group: 'Administration', Icon: Users },
];

const NAV_GROUPS = ['Workspace', 'Orders', 'Catalogue', 'Inventory', 'Operations', 'Finance', 'Administration'] as const;

export interface ShellUserSummary {
  email: string;
  role: string;
  aal: 'aal1' | 'aal2';
  activeOrganizationId: string;
  organizationName: string;
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
}

export function AppShell({
  children,
  initialTheme,
  user,
}: {
  children: React.ReactNode;
  initialTheme: ThemeMode;
  user?: ShellUserSummary;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({
    Catalogue: true,
    Inventory: true,
    Operations: true,
    Finance: true,
    Administration: true,
  });
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  useEffect(() => {
    try {
      const savedCollapsed = window.localStorage.getItem('sidomni_sidebar_collapsed');
      if (savedCollapsed === 'true') setCollapsed(true);
      const savedGroups = window.localStorage.getItem('sidomni_sidebar_groups');
      if (savedGroups) {
        const parsed = JSON.parse(savedGroups) as Record<string, boolean> | null;
        if (parsed && typeof parsed === 'object') setCollapsedGroups(parsed);
      }
    } catch {
      // Ignore storage errors
    } finally {
      setPrefsLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!prefsLoaded) return;
    try {
      window.localStorage.setItem('sidomni_sidebar_collapsed', String(collapsed));
    } catch {
      // Ignore
    }
  }, [collapsed, prefsLoaded]);

  useEffect(() => {
    if (!prefsLoaded) return;
    try {
      window.localStorage.setItem('sidomni_sidebar_groups', JSON.stringify(collapsedGroups));
    } catch {
      // Ignore
    }
  }, [collapsedGroups, prefsLoaded]);

  useEffect(() => {
    const activeItem = NAV_ITEMS.find(
      (i) => pathname === i.href || (i.href !== '/overview' && pathname.startsWith(`${i.href}/`)),
    );
    if (activeItem) {
      setCollapsedGroups((prev) => ({ ...prev, [activeItem.group]: false }));
    }
  }, [pathname]);

  const toggleGroup = (groupName: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }));
  };

  const handleSwitchOrg = async (targetOrgId: string) => {
    try {
      await apiFetch('/auth/switch-org', {
        method: 'POST',
        body: JSON.stringify({ organizationId: targetOrgId }),
      });
      router.refresh();
    } catch {
      // Keep active organization unchanged if switch fails
    }
  };

  const handleLogout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push('/login');
  };
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [alerts, setAlerts] = useState<Array<{ id: string; title: string; href: string; tone: 'warning' | 'info' | 'error' }>>([]);
  const mobileDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    apiFetch<{
      summary?: {
        pendingReturnRequestsCount?: number;
        lowStockCount?: number;
      };
      notificationPreferences?: {
        notifyLowStock?: boolean;
      };
    }>('/finance/analytics')
      .then((res) => {
        if (!active) return;
        const next: Array<{ id: string; title: string; href: string; tone: 'warning' | 'info' | 'error' }> = [];
        const pendingCount = res.summary?.pendingReturnRequestsCount ?? 0;
        if (pendingCount > 0) {
          next.push({
            id: 'pending-returns',
            title: `${String(pendingCount)} pending return/refund ${pendingCount === 1 ? 'request' : 'requests'}`,
            href: '/orders/returns',
            tone: 'warning',
          });
        }
        const lowStockCount = res.summary?.lowStockCount ?? 0;
        if ((res.notificationPreferences?.notifyLowStock ?? true) && lowStockCount > 0) {
          next.push({
            id: 'low-stock',
            title: `${String(lowStockCount)} ${lowStockCount === 1 ? 'SKU' : 'SKUs'} below safety stock`,
            href: '/inventory',
            tone: 'warning',
          });
        }
        setAlerts(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    const dialog = mobileDialogRef.current;
    if (!dialog) return;
    if (mobileOpen && !dialog.open) {
      dialog.showModal();
    } else if (!mobileOpen && dialog.open) {
      dialog.close();
    }
  }, [mobileOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if (
        e.key === '/' &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement?.tagName ?? '').toUpperCase())
      ) {
        e.preventDefault();
        setCmdOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const segments = pathname.split('/').filter(Boolean);
  const filteredNav = NAV_ITEMS.filter((item) =>
    item.label.toLowerCase().includes(cmdQuery.trim().toLowerCase()),
  );

  const renderNavLinks = (onNavigate?: () => void) => (
    <nav aria-label="Main navigation" className="flex flex-col gap-1.5 px-2 py-2.5">
      {NAV_GROUPS.map((groupName) => {
        const items = NAV_ITEMS.filter((i) => i.group === groupName);
        const isGroupCollapsed = !collapsed && groupName !== 'Workspace' && Boolean(collapsedGroups[groupName]);
        return (
          <div key={groupName} className="flex flex-col gap-0.5">
            {!collapsed && groupName !== 'Workspace' && (
              <button
                type="button"
                onClick={() => toggleGroup(groupName)}
                aria-expanded={!isGroupCollapsed}
                className="flex w-full items-center justify-between rounded-[6px] px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-sidebar-muted)] hover:bg-white/5 hover:text-[var(--color-sidebar-foreground)] cursor-pointer"
              >
                <span>{groupName}</span>
                {isGroupCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            )}
            {!isGroupCollapsed && items.map(({ href, label, Icon }) => {
              const isActive = pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  onClick={onNavigate}
                  title={collapsed ? label : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex min-h-[44px] lg:min-h-[34px] items-center gap-3 rounded-[8px] px-3 text-[13.5px] font-medium transition-colors duration-150 ${
                    isActive
                      ? 'bg-[var(--color-sidebar-selected)] text-[var(--color-accent-soft)] shadow-[inset_2px_0_0_0_var(--color-accent-soft)]'
                      : 'text-[var(--color-sidebar-foreground)] hover:bg-white/10'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
                  {!collapsed && <span className="truncate">{label}</span>}
                </Link>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen bg-[var(--color-background)] text-[var(--color-foreground)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[8px] focus:bg-[var(--color-primary)] focus:px-4 focus:py-2 focus:text-[var(--color-primary-foreground)]"
      >
        Skip to main content
      </a>

      {/* Desktop Collapsible Sidebar */}
      <aside
        aria-label="Sidebar"
        className={`hidden lg:sticky lg:top-0 lg:flex lg:h-screen flex-col border-r border-[var(--color-sidebar-border)] bg-[var(--color-sidebar)] text-[var(--color-sidebar-foreground)] transition-[width] duration-150 ${
          collapsed ? 'w-[64px]' : 'w-[244px]'
        }`}
      >
        <div className="flex h-[56px] items-center justify-between border-b border-[var(--color-sidebar-border)] px-3">
          <Link href="/overview" className="flex items-center overflow-hidden">
            {collapsed ? (
              <SidOmniLogo variant="icon" className="h-7 w-7" />
            ) : (
              <SidOmniLogo variant="full" surface="dark" className="h-7 w-auto" />
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--color-sidebar-muted)] hover:bg-white/10 hover:text-white cursor-pointer"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
        <div className="flex-1 overflow-y-auto">{renderNavLinks()}</div>
        {!collapsed && (
          <div className="border-t border-[var(--color-sidebar-border)] p-3 text-[12px] text-[var(--color-sidebar-muted)]">
            <p className="font-medium text-[var(--color-sidebar-foreground)]">SidOmni Operations</p>
            <p className="mt-0.5">One Platform. Every Channel.</p>
          </div>
        )}
      </aside>

      {/* Mobile Navigation Drawer (<dialog>) */}
      <dialog
        ref={mobileDialogRef}
        aria-label="Mobile navigation drawer"
        onCancel={(e) => {
          e.preventDefault();
          setMobileOpen(false);
        }}
        onClick={(e) => {
          if (e.target === mobileDialogRef.current) setMobileOpen(false);
        }}
        className="m-0 h-full max-h-full w-[280px] max-w-[85vw] border-r border-[var(--color-sidebar-border)] bg-[var(--color-sidebar)] p-0 text-[var(--color-sidebar-foreground)] backdrop:bg-black/50 overscroll-contain open:flex open:flex-col"
      >
        <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-[var(--color-sidebar-border)] px-4">
          <SidOmniLogo variant="full" surface="dark" className="h-7 w-auto" />
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[8px] text-[var(--color-sidebar-foreground)] hover:bg-white/10 cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {user && (
          <div className="shrink-0 border-b border-[var(--color-sidebar-border)] px-4 py-3 sm:hidden">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-[var(--color-sidebar-muted)]" aria-hidden="true" />
                {user.organizations.length > 1 ? (
                  <select
                    aria-label="Active organization (mobile)"
                    value={user.activeOrganizationId}
                    onChange={(e) => void handleSwitchOrg(e.target.value)}
                    className="min-h-[36px] rounded-[6px] border border-[var(--color-sidebar-border)] bg-[var(--color-sidebar)] px-2 py-1 text-[12px] font-medium text-[var(--color-sidebar-foreground)]"
                  >
                    {user.organizations.map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="truncate font-medium">{user.organizationName}</span>
                )}
              </div>
              <StatusIndicator
                tone={user.aal === 'aal2' ? 'success' : 'warning'}
                label={user.aal === 'aal2' ? 'MFA' : 'No MFA'}
              />
            </div>
          </div>
        )}
        <div className="flex-1 overflow-y-auto">{renderNavLinks(() => setMobileOpen(false))}</div>
      </dialog>

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <OfflineBanner />

        <header className="sticky top-0 z-30 flex h-[56px] items-center justify-between gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>

            {/* Breadcrumbs */}
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
              <Link
                href="/overview"
                className="inline-flex min-h-[24px] shrink-0 whitespace-nowrap items-center font-medium text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"
              >
                SidOmni
              </Link>
              {segments.map((seg, idx) => {
                const href = '/' + segments.slice(0, idx + 1).join('/');
                const isLast = idx === segments.length - 1;
                const label = formatBreadcrumbSegment(seg);
                return (
                  <React.Fragment key={href}>
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0 text-[var(--color-muted-foreground)]"
                      aria-hidden="true"
                    />
                    {isLast ? (
                      <span className="truncate font-semibold text-[var(--color-foreground)]">{label}</span>
                    ) : (
                      <Link
                        href={href}
                        className="inline-flex min-h-[24px] items-center truncate text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"
                      >
                        {label}
                      </Link>
                    )}
                  </React.Fragment>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCmdOpen(true)}
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only lg:not-sr-only">Search</span>
              <kbd
                aria-hidden="true"
                className="hidden lg:inline rounded border border-[var(--color-border)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-muted-foreground)]"
              >
                Ctrl K
              </kbd>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setNotifOpen(true)}
              aria-label={`Notifications: ${String(alerts.length)}`}
              className="relative"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {alerts.length > 0 && (
                <span
                  aria-hidden="true"
                  className="ml-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[10px] font-semibold text-[var(--color-primary-foreground)]"
                >
                  {alerts.length}
                </span>
              )}
            </Button>

            <ThemeToggle initialTheme={initialTheme} />

            {user && (
              <div className="hidden sm:flex items-center gap-2 border-l border-[var(--color-border)] pl-2">
                <div className="flex items-center gap-1.5 text-[12px]">
                  <Building2 className="h-3.5 w-3.5 text-[var(--color-muted-foreground)]" aria-hidden="true" />
                  {user.organizations.length > 1 ? (
                    <select
                      aria-label="Active organization"
                      value={user.activeOrganizationId}
                      onChange={(e) => void handleSwitchOrg(e.target.value)}
                      className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[12px] font-medium"
                    >
                      {user.organizations.map((org) => (
                        <option key={org.id} value={org.id}>
                          {org.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="max-w-[110px] xl:max-w-[150px] truncate font-medium" title={`${user.email} · ${formatStatusLabel(user.role)}`}>
                      {user.organizationName}
                    </span>
                  )}
                </div>
                <span className="hidden lg:inline-flex">
                  <StatusIndicator
                    tone={user.aal === 'aal2' ? 'success' : 'warning'}
                    label={user.aal === 'aal2' ? 'MFA Verified' : 'MFA Pending'}
                  />
                </span>
              </div>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden md:inline">Sign out</span>
            </Button>
          </div>
        </header>

        <main id="main-content" className="mx-auto w-full max-w-[1680px] flex-1 p-4 sm:p-6">
          {children}
        </main>
      </div>

      {/* Notifications Dialog */}
      <Dialog
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        title="Workspace Notifications"
        description="Operational alerts derived from live organization activity."
      >
        {alerts.length === 0 ? (
          <p className="py-4 text-[13px] text-[var(--color-muted-foreground)]">
            All operational queues and stock levels are healthy.
          </p>
        ) : (
          <ul className="space-y-2">
            {alerts.map((a) => (
              <li key={a.id}>
                <Link
                  href={a.href}
                  onClick={() => setNotifOpen(false)}
                  className="flex items-center justify-between rounded-[8px] border border-[var(--color-border)] px-3 py-2.5 text-[13px] hover:bg-[var(--color-surface-secondary)]"
                >
                  <span>{a.title}</span>
                  <ChevronRight className="h-4 w-4 text-[var(--color-muted-foreground)]" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      {/* Command Palette Dialog */}
      <Dialog
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        title="Command Palette"
        description="Jump to a workspace route."
      >
        <div className="space-y-3">
          <input
            type="search"
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
            placeholder="Filter routes..."
            aria-label="Filter routes"
            autoFocus
            className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
          />
          <ul className="space-y-1">
            {filteredNav.map(({ href, label, Icon }) => (
              <li key={href}>
                <Link
                  href={href}
                  onClick={() => setCmdOpen(false)}
                  className="flex min-h-[44px] sm:min-h-[38px] items-center gap-3 rounded-[8px] px-3 text-[14px] hover:bg-[var(--color-surface-secondary)]"
                >
                  <Icon className="h-4 w-4 text-[var(--color-primary)]" aria-hidden={true} />
                  <span>{label}</span>
                </Link>
              </li>
            ))}
            {filteredNav.length === 0 && (
              <li className="px-3 py-4 text-center text-[13px] text-[var(--color-muted-foreground)]">
                No matching routes
              </li>
            )}
          </ul>
        </div>
      </Dialog>
    </div>
  );
}
