"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  PlusCircle,
  SearchCheck,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

interface HealthSummary {
  storage: {
    mode: string;
    persistentInProd: boolean;
    detail: string;
  };
  gemini: {
    configured: boolean;
    status: string;
    primaryModel: string;
    message: string;
  };
  metrics: {
    totalReports: number;
    lostReports: number;
    foundReports: number;
    potentialMatches: number;
    recoveredItems: number;
    agentEventsRecorded: number;
  };
}

export default function HomePage() {
  const { user, demoAccounts, loginDemo } = useAuth();
  const [health, setHealth] = useState<HealthSummary | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/health", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setHealth(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-10">
      <section className="rounded-3xl bg-gradient-to-br from-[#0f2544] via-[#133159] to-[#0f766e] px-6 py-12 text-white shadow-lg sm:px-10 sm:py-16">
        <div className="max-w-3xl space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3.5 py-1 text-xs font-semibold tracking-wide text-teal-100">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            PromptWars 2026 — Multi-Agent Lost &amp; Found Detective
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight sm:text-5xl">
            Lost something? Let AI find the connection.
          </h1>
          <p className="text-base text-slate-100 sm:text-lg">
            FindBack AI connects lost-item reports with found-item submissions
            across campus and events using Gemini multimodal intelligence,
            explainable weighted matching, private ownership verification, and
            coordinated recovery.
          </p>

          <div className="flex flex-wrap gap-4 pt-2">
            <Link
              href="/report/lost"
              className="inline-flex min-h-[50px] items-center gap-2.5 rounded-xl bg-white px-6 py-3 text-base font-bold text-[#0f2544] shadow-sm hover:bg-teal-50"
            >
              <SearchCheck className="h-5 w-5 text-[#0d9488]" aria-hidden="true" />
              I Lost Something
            </Link>
            <Link
              href="/report/found"
              className="inline-flex min-h-[50px] items-center gap-2.5 rounded-xl border-2 border-teal-200 bg-[#0d9488] px-6 py-3 text-base font-bold text-white shadow-sm hover:bg-[#0f766e]"
            >
              <PlusCircle className="h-5 w-5" aria-hidden="true" />
              I Found Something
            </Link>
          </div>

          {!user && demoAccounts.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2.5 rounded-2xl border border-white/20 bg-white/10 p-3.5 text-sm">
              <span className="font-medium text-teal-100">
                Quick Evaluator Demo Sign-In:
              </span>
              {demoAccounts.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => void loginDemo(acc.email)}
                  className="inline-flex min-h-[38px] items-center rounded-lg bg-white/95 px-3 py-1.5 text-xs font-bold text-[#0f2544] hover:bg-white"
                >
                  {acc.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby="live-metrics-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="live-metrics-heading"
            className="text-xl font-bold text-slate-900"
          >
            Live Platform State
          </h2>
          {health && (
            <span className="text-xs font-medium text-slate-600">
              AI: {health.gemini.status} ({health.gemini.primaryModel}) •
              Storage: {health.storage.mode}
            </span>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Submitted Reports
            </p>
            <p className="mt-2 text-3xl font-extrabold text-[#0f2544]">
              {health ? health.metrics.totalReports : "—"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {health
                ? `${health.metrics.lostReports} lost • ${health.metrics.foundReports} found`
                : "Loading actual database counts..."}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              AI Potential Matches
            </p>
            <p className="mt-2 text-3xl font-extrabold text-[#0d9488]">
              {health ? health.metrics.potentialMatches : "—"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Explainable multimodal &amp; metadata scoring
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Verified Recoveries
            </p>
            <p className="mt-2 text-3xl font-extrabold text-emerald-700">
              {health ? health.metrics.recoveredItems : "—"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Confirmed after private Q&amp;A &amp; finder review
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Agent Workflow Events
            </p>
            <p className="mt-2 text-3xl font-extrabold text-slate-900">
              {health ? health.metrics.agentEventsRecorded : "—"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Recorded from real backend agent executions
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="agents-overview-heading" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2
            id="agents-overview-heading"
            className="text-xl font-bold text-slate-900"
          >
            Coordinated 4-Agent Recovery Workflow
          </h2>
          <Link
            href="/agents"
            className="inline-flex items-center gap-1 text-sm font-semibold text-[#0f766e] hover:underline"
          >
            View Live Timeline
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-[#0f2544]">
              <Sparkles className="h-5 w-5 text-[#0d9488]" aria-hidden="true" />
              <h3 className="font-bold">1. Item Intelligence</h3>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Analyzes uploaded photos once with Gemini multimodal capabilities,
              extracts structured attributes, and flags sensitive IDs.
            </p>
          </article>

          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-[#0f2544]">
              <SearchCheck
                className="h-5 w-5 text-[#0d9488]"
                aria-hidden="true"
              />
              <h3 className="font-bold">2. Match Detective</h3>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Filters compatible candidates and scores image (40%), description
              (30%), location (20%), and time (10%), adapting cleanly when photos
              are absent.
            </p>
          </article>

          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-[#0f2544]">
              <ShieldCheck
                className="h-5 w-5 text-[#0d9488]"
                aria-hidden="true"
              />
              <h3 className="font-bold">3. Ownership Verification</h3>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Generates questions from private distinguishing clues without
              leaking answers, evaluates claimant replies, and escalates to human
              review.
            </p>
          </article>

          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-[#0f2544]">
              <Bot className="h-5 w-5 text-[#0d9488]" aria-hidden="true" />
              <h3 className="font-bold">4. Recovery Coordinator</h3>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Dispatches persistent notifications, guards recovery state
              transitions, and logs every action to the audit timeline.
            </p>
          </article>
        </div>
      </section>

      <section
        aria-labelledby="lifecycle-heading"
        className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <h2
          id="lifecycle-heading"
          className="text-lg font-bold text-slate-900"
        >
          Secure Recovery Lifecycle
        </h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            "Reported",
            "Potential Match",
            "Verification Pending",
            "Claim Review",
            "Approved",
            "Recovered",
          ].map((step, i) => (
            <li
              key={step}
              className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-800"
            >
              <CheckCircle2
                className="h-4 w-4 shrink-0 text-[#0d9488]"
                aria-hidden="true"
              />
              <span>
                {i + 1}. {step}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
