import { NavLink } from "react-router";
import {
  LayoutDashboard,
  CandlestickChart,
  Receipt,
  Store,
  LineChart,
  PanelLeftClose,
  PanelLeftOpen,
  Settings as SettingsIcon,
  User,
} from "lucide-react";
import Hint from "@/components/app/Hint";
import OrbitMark from "@/components/OrbitMark";

const LINKS = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/markets", label: "Markets", icon: Store },
  { to: "/trade", label: "Trade", icon: CandlestickChart },
  { to: "/performance", label: "Performance", icon: LineChart },
  { to: "/transactions", label: "Transactions", icon: Receipt },
];

const FOOTER_LINKS = [
  { to: "/profile", label: "Profile", icon: User },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

function Item({ to, label, icon: Icon, collapsed }) {
  return (
    <Hint label={label} side="right" disabled={!collapsed}>
    <NavLink
      to={to}
      className={({ isActive }) =>
        // The active item carries the accent on the icon and a rail on the
        // edge, not on the label — a coloured word in a list of plain ones is
        // harder to scan than a marker in a fixed position.
        `relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-colors ${
          isActive
            ? "bg-brand/10 text-foreground"
            : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground"
        }`
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span
              aria-hidden="true"
              className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand"
            />
          )}
          <Icon
            className={`size-4.5 shrink-0 ${isActive ? "text-brand" : ""}`}
            aria-hidden="true"
          />
          <span className={collapsed ? "sr-only" : ""}>{label}</span>
        </>
      )}
    </NavLink>
    </Hint>
  );
}

export default function Sidebar({ collapsed = false, onToggle }) {
  return (
    <aside
      className={`flex h-full flex-col border-r border-line bg-panel transition-[width] duration-200 ${
        collapsed ? "w-[68px] px-2.5" : "w-60 px-4"
      } py-5`}
    >
      {/* Brand on the left, a single collapse toggle on its right. When the
          rail is slim there is only room for the toggle, so the brand steps
          aside and the icon centres. Desktop only — the mobile drawer passes
          no onToggle and is always full width. */}
      <div className="mb-6 flex items-center px-1.5">
        {!collapsed && (
          <NavLink to="/" className="flex min-w-0 items-center gap-2">
            <OrbitMark className="size-7 shrink-0 text-brand" title="Orbit" />
            <span className="font-display text-lg font-bold tracking-tight text-foreground">
              Orbit
            </span>
          </NavLink>
        )}
        {onToggle && (
          <Hint label={collapsed ? "Expand sidebar" : "Collapse sidebar"} side="right">
          <button
            type="button"
            onClick={onToggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground ${
              collapsed ? "mx-auto" : "ml-auto"
            }`}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4.5" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="size-4.5" aria-hidden="true" />
            )}
          </button>
          </Hint>
        )}
      </div>

      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto">
        {LINKS.map((link) => (
          <Item key={link.to} {...link} collapsed={collapsed} />
        ))}
      </nav>

      <div className="flex flex-col gap-1 border-t border-line pt-4">
        {FOOTER_LINKS.map((link) => (
          <Item key={link.to} {...link} collapsed={collapsed} />
        ))}
      </div>
    </aside>
  );
}
