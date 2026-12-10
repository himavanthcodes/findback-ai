"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Bot,
  Compass,
  FileSearch,
  LogIn,
  LogOut,
  Menu,
  PackageCheck,
  PlusCircle,
  SearchCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useAuth } from "./AuthProvider";

const NAV_LINKS = [
  { href: "/", label: "Home", icon: Compass },
  { href: "/report/lost", label: "Report Lost", icon: SearchCheck },
  { href: "/report/found", label: "Report Found", icon: PlusCircle },
  { href: "/reports", label: "My Reports", icon: FileSearch },
  { href: "/matches", label: "AI Matches", icon: Sparkles },
  { href: "/claims", label: "Recovery", icon: PackageCheck },
  { href: "/agents", label: "Agents", icon: Bot },
];

export function Navbar() {
  const pathname = usePathname();
  const { user, unreadNotifications, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0b1d3a] text-white shadow-sm">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2.5 rounded-xl px-2 py-1 text-lg font-bold tracking-tight text-white hover:bg-white/10"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0d9488] text-white shadow-inner">
            <SearchCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="flex flex-col leading-none">
            <span>FindBack AI</span>
            <span className="text-[10px] font-medium tracking-wider text-teal-200 uppercase">
              Lost &amp; Found Detective
            </span>
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 lg:flex"
        >
          {NAV_LINKS.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[#0d9488] text-white shadow-sm"
                    : "text-slate-100 hover:bg-white/10"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <Link
            href="/notifications"
            aria-label={`Notifications${
              unreadNotifications > 0
                ? `, ${unreadNotifications} unread`
                : ""
            }`}
            className={`relative inline-flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl px-2.5 py-2 text-sm font-medium transition-colors ${
              pathname === "/notifications"
                ? "bg-[#0d9488] text-white"
                : "text-slate-100 hover:bg-white/10"
            }`}
          >
            <Bell className="h-5 w-5" aria-hidden="true" />
            {unreadNotifications > 0 && (
              <span className="ml-1 inline-flex min-w-[20px] items-center justify-center rounded-full bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-slate-950">
                {unreadNotifications}
              </span>
            )}
          </Link>

          {user ? (
            <div className="hidden items-center gap-2 sm:flex">
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium text-teal-100">
                {user.isDemo && (
                  <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-slate-950 uppercase">
                    Demo
                  </span>
                )}
                <span className="max-w-[140px] truncate">{user.name}</span>
              </span>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/20 px-3 py-1.5 text-sm font-medium text-white hover:bg-white/10"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Sign out
              </button>
            </div>
          ) : (
            <Link
              href="/auth"
              className="hidden min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0d9488] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#0f766e] sm:inline-flex"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Sign in
            </Link>
          )}

          <button
            type="button"
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav-menu"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/20 text-white hover:bg-white/10 lg:hidden"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          id="mobile-nav-menu"
          aria-label="Mobile"
          className="border-t border-white/15 bg-[#071429] px-4 py-3 lg:hidden"
        >
          <ul className="space-y-1">
            {NAV_LINKS.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-[44px] items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium ${
                      active
                        ? "bg-[#0d9488] text-white"
                        : "text-slate-100 hover:bg-white/10"
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="border-t border-white/15 pt-2">
              {user ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="text-xs font-medium text-teal-100">
                    {user.isDemo ? "[Demo] " : ""}
                    {user.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      void logout();
                    }}
                    className="min-h-[40px] rounded-xl border border-white/25 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Sign out
                  </button>
                </div>
              ) : (
                <Link
                  href="/auth"
                  onClick={() => setMobileOpen(false)}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0d9488] px-3 py-2 text-sm font-semibold text-white"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  Sign in / Demo Accounts
                </Link>
              )}
            </li>
          </ul>
        </nav>
      )}
    </header>
  );
}
