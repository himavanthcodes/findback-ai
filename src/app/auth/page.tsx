"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, KeyRound, UserPlus } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export default function AuthPage() {
  const router = useRouter();
  const { user, demoAccounts, loginDemo, refreshAuth } = useAuth();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint =
        tab === "login" ? "/api/auth/login" : "/api/auth/register";
      const body =
        tab === "login" ? { email, password } : { name, email, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Authentication failed.");
        return;
      }
      await refreshAuth();
      router.push("/reports");
    } catch {
      setError("Network error during authentication.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Campus Account Access
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Server-verified session cookies protect your reports, private item
          clues, and claim decisions.
        </p>
      </div>

      {user && (
        <div className="rounded-2xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-950">
          Currently signed in as <strong>{user.name}</strong> ({user.email}).
        </div>
      )}

      <section
        aria-labelledby="demo-accounts-heading"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="demo-accounts-heading"
          className="text-sm font-bold uppercase tracking-wide text-slate-700"
        >
          Demo Campus Accounts (One-Click Switch)
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Use two separate demo accounts to test the full Lost → Found →
          Verification → Recovery workflow.
        </p>
        <div className="mt-3 flex flex-wrap gap-2.5">
          {demoAccounts.map((acc) => (
            <button
              key={acc.id}
              type="button"
              onClick={async () => {
                const ok = await loginDemo(acc.email);
                if (ok) router.push("/reports");
              }}
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0d9488] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0f766e]"
            >
              Sign in as {acc.name}
            </button>
          ))}
        </div>
      </section>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex gap-2 border-b border-slate-200 pb-3">
          <button
            type="button"
            onClick={() => {
              setTab("login");
              setError(null);
            }}
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold ${
              tab === "login"
                ? "bg-[#0f2544] text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("register");
              setError(null);
            }}
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold ${
              tab === "register"
                ? "bg-[#0f2544] text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {tab === "register" && (
            <div>
              <label
                htmlFor="auth-name"
                className="block text-sm font-semibold text-slate-900"
              >
                Full name <span aria-hidden="true">*</span>
              </label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              className="block text-sm font-semibold text-slate-900"
            >
              Campus email <span aria-hidden="true">*</span>
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="block text-sm font-semibold text-slate-900"
            >
              Password <span aria-hidden="true">*</span>
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={
                tab === "login" ? "current-password" : "new-password"
              }
              required
              minLength={tab === "register" ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[46px] w-full rounded-xl bg-[#0f2544] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#173660] disabled:opacity-50"
          >
            {submitting
              ? "Please wait..."
              : tab === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>
      </div>
    </div>
  );
}
