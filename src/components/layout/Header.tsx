"use client";

import { useSession, signOut } from "next-auth/react";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Bookmark,
  Bot,
  Boxes,
  ChartNoAxesColumn,
  ChevronDown,
  CircleUserRound,
  CodeXml,
  Command,
  FileText,
  GitFork,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  LogOut,
  Menu,
  Plus,
  Search,
  Shield,
  Terminal,
  Upload,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import LocaleSwitcher from "@/components/LocaleSwitcher";
import { ActivationLink } from "@/components/dashboard/activation-link";
import { Tako } from "@/components/gateway/logo";
import { QuickSearch } from "./QuickSearch";
import { signInReturn, type Target } from "@/lib/gateway/target";
import { fetchJson, useAsync } from "@/hooks/useAsync";

type Item = [string, string, typeof Bot];

function Login({ close }: { close: () => void }) {
  const params = useSearchParams(),
    pathname = usePathname(),
    h = useTranslations("Header");
  const callbackUrl = signInReturn(pathname, params);
  return (
    <Link className="site-login" href={{ pathname: "/auth/signin", query: { callbackUrl } }} onClick={close}>
      {h("signIn")}
    </Link>
  );
}

export default function Header({ playground = true }: { playground?: boolean }) {
  const { data: session, status } = useSession();
  const h = useTranslations("Header"),
    t = useTranslations("Gateway"),
    f = useTranslations("Footer"),
    a = useTranslations("Agents");
  const pathname = usePathname();
  const [open, setOpen] = useState<string | null>(null);
  // Static pages share a layout. Look up model availability for this viewer
  // only when the menu opens, without baking a pilot ID into public HTML.
  const modelMenu = useAsync(
    () =>
      fetchJson<{ items: Target[] }>("/api/catalog?type=model&limit=1", {
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      }),
    [session?.user?.id, open],
    open === "/catalog"
  );
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        trigger.current = search.current;
        setOpen("search");
      }
      if (event.key === "Escape" && open) {
        setOpen(null);
        trigger.current?.focus();
      }
    };
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) setOpen(null);
    }
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const toggle = (id: string, e: React.MouseEvent<HTMLButtonElement>) => {
    trigger.current = e.currentTarget;
    setOpen(open === id ? null : id);
  };
  const primary: Item[] = [
    ["/catalog", t("catalog"), Boxes],
    ...(playground ? [["/playground", t("playground"), Terminal] as Item] : []),
    ["/pricing", t("pricing"), ChartNoAxesColumn],
    ["/docs", h("docs"), FileText],
    ["/install", t("tools"), CodeXml],
    ["/community", t("community"), LayoutGrid],
  ];
  const resources: Item[] = [
    ["/agents", h("agents"), Bot],
    ["/agents?kind=PROJECT", h("projects"), GitFork],
    ["/skills", h("skills"), Layers],
    ["/scenarios", f("scenarios"), LayoutGrid],
    ["/trending", useTranslations("Trending")("title"), ChartNoAxesColumn],
    ["/submit-agent", h("publishAgent"), Upload],
    ["/submit", useTranslations("Submit")("submitSkill"), Plus],
    ["/badge", f("badge"), CodeXml],
    ["/blog", f("blog"), FileText],
    ["/openclaw", t("openclaw"), Terminal],
    ["/install", h("install"), Terminal],
  ];
  const catalog: Item[] = [
    ...(modelMenu.data?.items.length ? [["/catalog?type=model", t("model"), Boxes] as Item] : []),
    ["/catalog?type=agent", t("agent"), Bot],
    ["/catalog?price=free", a("pricingFree"), KeyRound],
    ["/catalog?protocol=OPENAI_COMPAT", "OpenAI", CodeXml],
    ["/catalog?protocol=A2A", "A2A", Boxes],
    ["/catalog?protocol=MCP", "MCP", Terminal],
    ["/scenarios", f("scenarios"), LayoutGrid],
  ];
  const account: Item[] = [
    ["/dashboard", t("console"), LayoutGrid],
    ["/dashboard?tab=keys", h("apiUsage"), KeyRound],
    ["/profile", h("myListings"), List],
    ["/bookmarks", h("myBookmarks"), Bookmark],
    ["/submit-agent", h("publishAgent"), Upload],
  ];
  if ((session?.user as { role?: string })?.role === "admin") account.push(["/admin", h("adminPanel"), Shield]);
  function renderLinks(items: Item[]) {
    return items.map(([href, label, Icon]) => (
      <Link key={href} href={href} onClick={close}>
        <Icon size={17} />
        {label}
      </Link>
    ));
  }
  const accountMenu = (
    <>
      {renderLinks(account)}
      <button type="button" onClick={() => void signOut()}>
        <LogOut size={16} />
        {h("signOut")}
      </button>
    </>
  );
  const login = (
    <Suspense>
      <Login close={close} />
    </Suspense>
  );
  return (
    <header ref={root} className="site-header">
      <a className="site-skip" href="#main">
        {h("skipToContent")}
      </a>
      <div className="site-bar">
        <Link href="/" aria-label="TakoAPI" className="site-brand" onClick={close}>
          <Tako />
          TakoAPI
        </Link>
        <nav aria-label={h("mainNav")} className="site-nav">
          {primary.map(([href, label]) => {
            const children = href === "/community" ? resources : href === "/catalog" ? catalog : null;
            return (
              <div key={href} className="site-group">
                <Link href={href} aria-current={pathname === href ? "page" : undefined} onClick={close}>
                  {label}
                </Link>
                {children && (
                  <>
                    <button
                      aria-label={label + " " + h("openMenu")}
                      onClick={(e) => toggle(href, e)}
                      aria-expanded={open === href}
                    >
                      <ChevronDown size={13} />
                    </button>
                    {open === href && <div className="site-panel wide">{renderLinks(children)}</div>}
                  </>
                )}
              </div>
            );
          })}
        </nav>
        <div className="site-tray">
          <Link className="site-native-search" href="/community#community-search" aria-label={h("search")}>
            <Search size={18} />
          </Link>
          <button aria-label={h("search")} ref={search} onClick={(e) => toggle("search", e)} className="site-find">
            <Search size={18} />
            <kbd>
              <Command size={11} /> K
            </kbd>
          </button>
          <LocaleSwitcher className="site-language" />
          <div className="site-desktop">{status === "unauthenticated" && login}</div>
          <div onClick={close} className="site-cta">
            {session ? (
              <Link href="/dashboard">
                <LayoutGrid size={16} />
                {t("console")}
              </Link>
            ) : (
              <ActivationLink destination="/dashboard?tab=keys" className="site-key" source="header">
                {h("getApiKey")}
              </ActivationLink>
            )}
          </div>
          {session && (
            <div className="site-group site-desktop">
              <button
                aria-label={h("account")}
                aria-expanded={open === "account"}
                onClick={(e) => toggle("account", e)}
              >
                <CircleUserRound size={22} />
              </button>
              {open === "account" && (
                <div className="site-panel">
                  <strong>{session.user?.name || h("account")}</strong>
                  {accountMenu}
                </div>
              )}
            </div>
          )}
          <button
            aria-label={h(open === "mobile" ? "closeMenu" : "openMenu")}
            onClick={(e) => toggle("mobile", e)}
            className="site-mobile"
            aria-expanded={open === "mobile"}
          >
            {open === "mobile" ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
      </div>
      {open === "mobile" && (
        <nav className="site-panel site-drawer" aria-label={h("mainNav")}>
          {renderLinks(primary)}
          <hr />
          {renderLinks(resources.slice(0, -1))}
          <hr />
          {session ? (
            accountMenu
          ) : (
            <>
              {login}
              <ActivationLink className="site-signup" destination="/dashboard?tab=keys" source="header">
                {h("getApiKey")}
              </ActivationLink>
            </>
          )}
        </nav>
      )}
      {open === "search" && (
        <QuickSearch
          close={close}
          items={[
            ...primary,
            ...resources.slice(0, -1),
            ["/dashboard", t("console"), LayoutGrid],
            ["/dashboard?tab=keys", h("apiUsage"), KeyRound],
          ]}
        />
      )}
    </header>
  );
}
