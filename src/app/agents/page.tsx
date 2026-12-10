"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bot, Database, RefreshCw, Sparkles } from "lucide-react";
import type { AgentEventRecord } from "@/lib/types";

interface AgentEventsResponse {
  events: AgentEventRecord[];
  gemini: {
    configured: boolean;
    status: string;
    primaryModel: string;
    fallbackModel: string;
    activeModelUsed?: string;
    message: string;
  };
  storage: {
    mode: string;
    persistentInProd: boolean;
    imageStorage: string;
    detail: string;
  };
}

export default function AgentsPage() {
  const [data, setData] = useState<AgentEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/agents/events", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/agents/events", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (active && json) setData(json);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            Multi-Agent Activity Timeline
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Live backend execution log of Item Intelligence, Match Detective,
            Ownership Verification, and Recovery Coordinator agents.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 font-bold text-[#0f2544]">
              <Sparkles className="h-5 w-5 text-[#0d9488]" aria-hidden="true" />
              <h2>Gemini Provider Status: {data.gemini.status}</h2>
            </div>
            <p className="mt-1 text-sm text-slate-700">{data.gemini.message}</p>
            <p className="mt-2 text-xs text-slate-500">
              Primary: {data.gemini.primaryModel} • Fallback:{" "}
              {data.gemini.fallbackModel}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 font-bold text-[#0f2544]">
              <Database className="h-5 w-5 text-[#0d9488]" aria-hidden="true" />
              <h2>Storage Adapter: {data.storage.mode}</h2>
            </div>
            <p className="mt-1 text-sm text-slate-700">{data.storage.detail}</p>
            <p className="mt-2 text-xs text-slate-500">
              Image store: {data.storage.imageStorage} • Production persistent:{" "}
              {data.storage.persistentInProd ? "Yes" : "Local Dev Only"}
            </p>
          </div>
        </div>
      )}

      {!loading && (!data || data.events.length === 0) ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <Bot className="mx-auto h-9 w-9 text-slate-400" aria-hidden="true" />
          <p className="mt-2 text-base font-semibold text-slate-800">
            No backend agent events recorded yet.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Submit a lost or found report to observe the 4-agent workflow in
            real time.
          </p>
        </div>
      ) : (
        <ol className="space-y-3">
          {data?.events.map((evt) => (
            <li
              key={evt.id}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-lg bg-[#0f2544] px-2.5 py-1 text-xs font-bold text-white">
                    {evt.agentName}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      evt.status === "completed"
                        ? "bg-emerald-50 text-emerald-900"
                        : evt.status === "degraded"
                          ? "bg-amber-50 text-amber-900"
                          : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {evt.status}
                  </span>
                  <span className="text-xs font-medium text-slate-500">
                    {evt.action}
                  </span>
                </div>
                <span className="text-xs text-slate-500">
                  {evt.durationMs}ms •{" "}
                  {new Date(evt.createdAt).toLocaleString()}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-800">{evt.summary}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
