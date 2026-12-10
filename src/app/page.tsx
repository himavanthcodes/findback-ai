"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Camera,
  CheckCircle2,
  Clock,
  FileText,
  MapPin,
  PlusCircle,
  RefreshCw,
  SearchCheck,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

interface HealthSummary {
  ok: boolean;
  storage: {
    mode: string;
    persistentInProd: boolean;
    connected?: boolean;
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
  const [loadingHealth, setLoadingHealth] = useState(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  const fetchHealth = useCallback(async () => {
    setLoadingHealth(true);
    setHealthError(null);
    try {
      const res = await fetch("/api/health?includeStats=true", {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setHealthError(
          data?.error || "Unable to load live platform metrics right now."
        );
        return;
      }
      setHealth(data);
    } catch {
      setHealthError("Metrics request timed out or server is unreachable.");
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/health?includeStats=true", {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
      .then(async (r) => ({ ok: r.ok, data: await r.json() }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok || !data?.ok) {
          setHealthError(
            data?.error || "Unable to load live platform metrics right now."
          );
        } else {
          setHealth(data);
        }
      })
      .catch(() => {
        if (active) {
          setHealthError("Metrics request timed out or server is unreachable.");
        }
      })
      .finally(() => {
        if (active) setLoadingHealth(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-12">
      {/* Two-Column Hero */}
      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="grid items-center gap-8 lg:grid-cols-12">
          <div className="space-y-6 p-6 sm:p-10 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3.5 py-1 text-xs font-semibold text-teal-900">
              <Sparkles className="h-3.5 w-3.5 text-[#0d9488]" aria-hidden="true" />
              FindBack AI • Campus &amp; Event Recovery Platform
            </div>

            <div className="space-y-3">
              <h1 className="text-3xl font-extrabold tracking-tight text-[#0b1d3a] sm:text-5xl">
                Lost doesn&apos;t mean gone.
              </h1>
              <p className="text-lg font-semibold text-[#0f766e]">
                Intelligent matching. Secure verification. Successful reunions.
              </p>
              <p className="max-w-2xl text-base text-slate-600">
                FindBack AI connects lost-item reports with found submissions by
                analyzing photos, descriptions, locations, and timestamps—then
                verifies rightful owners privately before finder-approved
                handover.
              </p>
            </div>

            <div className="flex flex-wrap gap-3.5">
              <Link
                href="/report/lost"
                className="inline-flex min-h-[50px] items-center gap-2.5 rounded-xl bg-[#0b1d3a] px-6 py-3 text-base font-bold text-white shadow-sm transition-colors hover:bg-[#15315b]"
              >
                <SearchCheck className="h-5 w-5 text-teal-300" aria-hidden="true" />
                I Lost Something
              </Link>
              <Link
                href="/report/found"
                className="inline-flex min-h-[50px] items-center gap-2.5 rounded-xl bg-[#0f766e] px-6 py-3 text-base font-bold text-white shadow-sm transition-colors hover:bg-[#115e59]"
              >
                <PlusCircle className="h-5 w-5" aria-hidden="true" />
                I Found Something
              </Link>
            </div>

            <p className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <ShieldCheck
                className="h-4 w-4 shrink-0 text-[#0d9488]"
                aria-hidden="true"
              />
              <span>
                Private clues stay hidden on the server • Human finder approval
                is always required before recovery
              </span>
            </p>

            {!user && demoAccounts.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-bold tracking-wide text-slate-700 uppercase">
                  Evaluator Demo Access (Isolated Sandbox Accounts)
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {demoAccounts.map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => void loginDemo(acc.email)}
                      className="inline-flex min-h-[40px] items-center rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-[#0b1d3a] shadow-xs hover:bg-teal-50"
                    >
                      Demo: {acc.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Illustrative AI Matching Visualization */}
          <div className="border-t border-slate-200 bg-gradient-to-br from-[#0b1d3a] via-[#11294f] to-[#0f766e] p-6 text-white sm:p-8 lg:col-span-5 lg:border-t-0 lg:border-l">
            <figure className="space-y-4">
              <div className="flex items-center justify-between text-xs text-teal-100">
                <span className="font-semibold uppercase tracking-wider">
                  AI Detective Connection
                </span>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-medium">
                  Illustrative preview
                </span>
              </div>

              <div className="space-y-3 rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur-xs">
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl border border-white/15 bg-[#071429]/60 p-3">
                    <span className="inline-block rounded bg-sky-400/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-200 uppercase">
                      Lost Report
                    </span>
                    <p className="mt-1.5 font-bold text-white">
                      Wireless Headphones
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-300">
                      Main Library • 10:15 AM
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/15 bg-[#071429]/60 p-3">
                    <span className="inline-block rounded bg-teal-400/20 px-1.5 py-0.5 text-[10px] font-bold text-teal-200 uppercase">
                      Found Report
                    </span>
                    <p className="mt-1.5 font-bold text-white">
                      Black Sony Over-Ear
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-300">
                      Study Commons • 11:00 AM
                    </p>
                  </div>
                </div>

                {/* Lightweight signal bridge */}
                <div
                  aria-hidden="true"
                  className="grid grid-cols-4 gap-1.5 pt-1 text-center text-[11px]"
                >
                  <div className="rounded-lg bg-white/10 px-1.5 py-2">
                    <Camera className="mx-auto h-4 w-4 text-teal-200" />
                    <span className="mt-1 block font-medium">Image</span>
                  </div>
                  <div className="rounded-lg bg-white/10 px-1.5 py-2">
                    <FileText className="mx-auto h-4 w-4 text-teal-200" />
                    <span className="mt-1 block font-medium">Text</span>
                  </div>
                  <div className="rounded-lg bg-white/10 px-1.5 py-2">
                    <MapPin className="mx-auto h-4 w-4 text-teal-200" />
                    <span className="mt-1 block font-medium">Location</span>
                  </div>
                  <div className="rounded-lg bg-white/10 px-1.5 py-2">
                    <Clock className="mx-auto h-4 w-4 text-teal-200" />
                    <span className="mt-1 block font-medium">Time</span>
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-teal-300/30 bg-teal-500/20 px-3.5 py-2.5 text-xs">
                  <span className="flex items-center gap-2 font-semibold text-teal-50">
                    <ShieldCheck className="h-4 w-4 text-teal-200" aria-hidden="true" />
                    Private Verification &amp; Finder Confirmation
                  </span>
                  <span className="font-bold text-teal-100">Safe Handover</span>
                </div>
              </div>

              <figcaption className="text-xs text-teal-100/90">
                Illustrative workflow preview: real matches and metrics below are
                computed live from stored campus reports.
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      {/* Real Platform Metrics */}
      <section aria-labelledby="live-metrics-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="live-metrics-heading"
            className="text-xl font-bold text-slate-900"
          >
            Live Platform Metrics
          </h2>
          {health && (
            <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700">
              <span>
                AI: <strong>{health.gemini.status}</strong> (
                {health.gemini.primaryModel})
              </span>
              <span aria-hidden="true">•</span>
              <span>
                Storage: <strong>{health.storage.mode}</strong>
              </span>
            </span>
          )}
        </div>

        {healthError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{healthError}</span>
            </div>
            <button
              type="button"
              onClick={() => void fetchHealth()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry Metrics
            </button>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {loadingHealth && !health ? (
            Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                role="status"
                aria-label="Loading metric"
                className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white p-5"
              >
                <div className="h-3 w-28 rounded bg-slate-200" />
                <div className="mt-4 h-7 w-16 rounded bg-slate-200" />
              </div>
            ))
          ) : (
            <>
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
                <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  Active Reports
                </p>
                <p className="mt-2 text-3xl font-extrabold text-[#0b1d3a]">
                  {health ? health.metrics.totalReports : 0}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  {health
                    ? `${health.metrics.lostReports} lost • ${health.metrics.foundReports} found`
                    : "Unavailable"}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
                <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  AI Potential Matches
                </p>
                <p className="mt-2 text-3xl font-extrabold text-[#0d9488]">
                  {health ? health.metrics.potentialMatches : 0}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Normalized multimodal &amp; metadata scoring
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
                <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  Verified Recoveries
                </p>
                <p className="mt-2 text-3xl font-extrabold text-emerald-700">
                  {health ? health.metrics.recoveredItems : 0}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Confirmed after private Q&amp;A &amp; finder approval
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
                <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  Agent Workflow Events
                </p>
                <p className="mt-2 text-3xl font-extrabold text-slate-900">
                  {health ? health.metrics.agentEventsRecorded : 0}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Recorded from real backend agent executions
                </p>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Connected 4-Agent Workflow */}
      <section aria-labelledby="agents-overview-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="agents-overview-heading"
            className="text-xl font-bold text-slate-900"
          >
            Connected 4-Agent Architecture
          </h2>
          <Link
            href="/agents"
            className="inline-flex items-center gap-1 text-sm font-semibold text-[#0f766e] hover:underline"
          >
            Inspect Live Agent Timeline
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        <ol className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {[
            {
              step: "Agent 1",
              title: "Item Intelligence",
              icon: Sparkles,
              desc: "Compresses and analyzes uploaded photos once with Gemini multimodal capabilities, extracting normalized attributes and detecting sensitive documents.",
            },
            {
              step: "Agent 2",
              title: "Match Detective",
              icon: SearchCheck,
              desc: "Pre-filters compatible candidates, compares photos, descriptions, attributes, locations, and timestamps using bounded normalized weights.",
            },
            {
              step: "Agent 3",
              title: "Ownership Verification",
              icon: ShieldCheck,
              desc: "Generates non-leading questions from private clues, evaluates claimant replies conservatively, and escalates to human review.",
            },
            {
              step: "Agent 4",
              title: "Recovery Coordinator",
              icon: Bot,
              desc: "Dispatches persistent notifications, enforces atomic lifecycle transitions, prevents duplicate recovery, and records audit logs.",
            },
          ].map((agent) => {
            const Icon = agent.icon;
            return (
              <li
                key={agent.step}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="rounded-lg bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-[#0b1d3a]">
                      {agent.step}
                    </span>
                    <Icon
                      className="h-5 w-5 text-[#0d9488]"
                      aria-hidden="true"
                    />
                  </div>
                  <h3 className="mt-3 text-base font-bold text-slate-900">
                    {agent.title}
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-600">{agent.desc}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* 6-Stage Recovery Lifecycle */}
      <section
        aria-labelledby="lifecycle-heading"
        className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <h2
          id="lifecycle-heading"
          className="text-lg font-bold text-slate-900"
        >
          End-to-End Recovery Lifecycle
        </h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          {[
            { name: "Reported", detail: "Report stored & indexed" },
            { name: "Potential Match", detail: "Explainable AI score" },
            { name: "Verification Pending", detail: "Private clue Q&A" },
            { name: "Claim Review", detail: "Finder reviews answers" },
            { name: "Approved", detail: "Handover unlocked" },
            { name: "Recovered", detail: "Confirmed return" },
          ].map((stage, i) => (
            <li
              key={stage.name}
              className="rounded-xl border border-slate-200 bg-slate-50 p-3"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-[#0b1d3a]">
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-[#0d9488]"
                  aria-hidden="true"
                />
                <span>
                  {i + 1}. {stage.name}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600">{stage.detail}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
