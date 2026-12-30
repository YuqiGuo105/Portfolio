import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import {
  Bell,
  Activity,
  BookOpen,
  Bot,
  BriefcaseBusiness,
  Building2,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Database,
  FileText,
  Gauge,
  Handshake,
  History,
  Images,
  Eye,
  Flag,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Radio,
  Route,
  ScrollText,
  ShieldCheck,
  UserCog,
  Users,
  X,
  Film,
} from "lucide-react";
import AdminTokenGate from "./AdminTokenGate";
import { useAdminSession } from "./AdminSessionContext";
import AdminNotifications from "./AdminNotifications";
import { avatarOf, initials } from "../../lib/adminNotifications.mjs";
import { supabase } from "../../supabase/supabaseClient";
import styles from "./AdminLayout.module.css";
import { ADMIN_API_DOCS_PATH } from "../../lib/adminApiDocs.mjs";

const NOTIFICATION_SERVICE_SWAGGER =
  process.env.NEXT_PUBLIC_NOTIFICATION_SERVICE_SWAGGER_URL ||
  "https://portfolio-notification-service-y45c2mnbja-uc.a.run.app/swagger-ui.html";

const KIBANA_DASHBOARD = process.env.NEXT_PUBLIC_KIBANA_DASHBOARD_URL ||
  "https://console.aiven.io/account/a5c1cacf06ce/project/yguo105-17e7/services/os-79250b0/overview";

const NAV_GROUPS = [
  {
    label: "Overview",
    items: [{ href: "/admin", label: "Dashboard", exact: true, icon: LayoutDashboard }],
  },
  {
    label: "Content",
    items: [
      { href: "/admin/blogs", label: "Tech blogs", icon: FileText },
      { href: "/admin/life-blogs", label: "Life blogs", icon: BookOpen },
      { href: "/admin/projects", label: "Projects", icon: BriefcaseBusiness },
      { href: "/admin/stories", label: "Stories", icon: Images },
      ...(process.env.NEXT_PUBLIC_MEDIA_PIPELINE === '1' ? [{ href: '/admin/media', label: 'Media library', icon: Film }] : []),
    ],
  },
  {
    label: "Audience",
    items: [
      { href: "/admin/subscriptions", label: "Subscribers", icon: Users },
      { href: "/admin/notifications", label: "Notifications", icon: Bell },
      { href: "/admin/visitors", label: "Visitor logs", icon: Eye },
      { href: "/admin/globe-flags", label: "Globe flags", icon: Flag },
      { href: "/admin/content-comments", label: "Content comments", icon: MessageSquare },
      { href: "/admin/referrals", label: "Referral requests", icon: Handshake },
      { href: "/admin/experience", label: "Work history", icon: Building2 },
    ],
  },
  {
    label: "AI Operations",
    items: [
      { href: "/admin/knowledge", label: "Knowledge base", icon: Database, adminOnly: true },
      { href: "/admin/conversations", label: "Conversations", icon: History },
      { href: "/admin/model-logs", label: "Model logs", icon: Activity, adminOnly: true },
      { href: "/admin/operations", label: "Operations timeline", icon: Route },
      { href: "/admin/cost-guardrails", label: "Cost guardrails", icon: ShieldCheck },
      ...(process.env.NEXT_PUBLIC_DISCOVERY_ENABLED === '1' ? [{ href: '/admin/discovery', label: 'Discovery & safety', icon: ShieldCheck }] : []),
      { href: "/admin/agent", label: "Operate console", icon: Bot },
      { href: KIBANA_DASHBOARD, label: "OpenSearch", icon: Gauge, external: true },
    ],
  },
  {
    label: "System",
    items: [
      { href: "/admin/jobs", label: "Jobs & audit", icon: ScrollText },
      { href: "/admin/users", label: "Admin users", icon: UserCog, ownerOnly: true },
      { href: ADMIN_API_DOCS_PATH, label: "Admin API", icon: Radio, adminOnly: true },
      { href: NOTIFICATION_SERVICE_SWAGGER, label: "Notification API", icon: Radio, external: true },
    ],
  },
];

export default function AdminLayout({ children, requiredPermission = "admin.read" }) {
  return (
    <AdminTokenGate requiredPermission={requiredPermission}>
      <AdminShell>{children}</AdminShell>
    </AdminTokenGate>
  );
}

function AdminShell({ children }) {
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const adminSession = useAdminSession();
  // The signed-in account's own picture (Google supplies one), with initials when there is none.
  const [account, setAccount] = useState({ url: "", name: "", email: "" });
  useEffect(() => {
    let live = true;
    supabase.auth.getSession().then(({ data }) => { if (live) setAccount(avatarOf(data?.session?.user)); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const activeGroup = NAV_GROUPS.find(group => group.items.some(item =>
    !item.external && (item.exact ? router.pathname === item.href : router.pathname.startsWith(item.href))));
  const activeItem = activeGroup?.items.find(item =>
    !item.external && (item.exact ? router.pathname === item.href : router.pathname.startsWith(item.href)));

  useEffect(() => {
    setNavOpen(false);
  }, [router.asPath]);

  useEffect(() => {
    if (!navOpen) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const close = event => { if (event.key === 'Escape') setNavOpen(false); };
    const desktop = window.matchMedia('(min-width: 881px)');
    const resize = () => { if (desktop.matches) setNavOpen(false); };
    document.addEventListener('keydown', close);
    desktop.addEventListener('change', resize);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', close);
      desktop.removeEventListener('change', resize);
    };
  }, [navOpen]);

  async function handleLogout() {
    await supabase.auth.signOut().catch(() => {});
    router.replace("/admin/login");
  }

  function isActive(item) {
    if (item.external) return false;
    if (item.exact) return router.pathname === item.href;
    return router.pathname.startsWith(item.href);
  }

  function navItem(item) {
    const Icon = item.icon;
    const content = (
      <>
        <Icon aria-hidden="true" size={17} strokeWidth={1.8} />
        <span>{item.label}</span>
        {item.external && <span className={styles.externalMark}>↗</span>}
      </>
    );
    const className = `${styles.navLink} ${isActive(item) ? styles.active : ""}`;
    if (item.external) {
      return (
        <a key={item.href} href={item.href} target="_blank" rel="noreferrer noopener" className={className}>
          {content}
        </a>
      );
    }
    return (
      <Link key={item.href} href={item.href}>
        <a className={className} aria-current={isActive(item) ? 'page' : undefined}>{content}</a>
      </Link>
    );
  }

  return (
      <div className={styles.shell}>
        <header className={styles.mobileHeader}>
          <button
            type="button"
            className={styles.iconButton}
            onClick={() => setNavOpen(true)}
            aria-label="Open admin navigation"
            aria-expanded={navOpen}
            aria-controls="admin-navigation"
            title="Open navigation"
          >
            <Menu size={20} />
          </button>
          <div className={styles.mobileBrand}>Yuqi Admin</div>
          <CircleUserRound size={21} aria-hidden="true" />
        </header>

        {navOpen && <button className={styles.backdrop} aria-label="Close navigation" onClick={() => setNavOpen(false)} />}
        <aside id="admin-navigation" className={`${styles.sidebar} ${navOpen ? styles.sidebarOpen : ""}`}>
          <div className={styles.brandRow}>
            <Link href="/admin"><a className={styles.brand}><img src="/assets/images/admin-brand.png" width="28" height="28" alt="" />Yuqi <span>Admin</span></a></Link>
            <button
              className={`${styles.iconButton} ${styles.mobileClose}`}
              type="button"
              onClick={() => setNavOpen(false)}
              aria-label="Close admin navigation"
              title="Close navigation"
            >
              <X size={19} />
            </button>
          </div>

          <nav className={styles.nav} aria-label="Admin navigation">
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className={styles.navGroup}>
                <div className={styles.navGroupTitle}>{group.label}</div>
                {group.items.filter((item) => (!item.ownerOnly || adminSession?.owner)
                  && (!item.adminOnly || adminSession?.role === 'ADMIN')).map(navItem)}
              </div>
            ))}
          </nav>

          <div className={styles.sidebarFooter}>
            <a href="https://www.yuqi.site" target="_blank" rel="noreferrer noopener" className={styles.siteLink}>
              <ChevronLeft size={16} />
              <span>Back to yuqi.site</span>
            </a>
            <button type="button" className={styles.logoutButton} onClick={handleLogout}>
              <LogOut size={16} />
              <span>Sign out</span>
            </button>
          </div>
        </aside>

        <main className={styles.main}>
          <div className={styles.topbar}>
            <nav aria-label="Breadcrumb" className={styles.breadcrumb}>
              <span>{activeGroup?.label || 'Workspace'}</span>
              <ChevronRight size={14} aria-hidden="true" />
              <strong>{activeItem?.label || 'Admin'}</strong>
            </nav>
            <div className={styles.topbarRight}>
              <AdminNotifications />
              <div className={styles.identity} title={account.name || adminSession?.email || account.email || undefined}>
                {/* The provider's own picture URL (for example Google's); a plain <img> avoids configuring remote image hosts. */}
                {account.url
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img className={styles.avatar} src={account.url} alt="" width={28} height={28} referrerPolicy="no-referrer" onError={() => setAccount((current) => ({ ...current, url: "" }))} />
                  : <span className={styles.avatarInitials} aria-hidden="true">{initials(account.name, adminSession?.email || account.email)}</span>}
                <span>{adminSession?.email || account.email || 'Admin workspace'}</span>
                <ShieldCheck size={15} aria-hidden="true" />
              </div>
            </div>
          </div>
          <div className={styles.content}>{children}</div>
        </main>
      </div>
  );
}
