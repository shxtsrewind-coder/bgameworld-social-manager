"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type Delivery = {
  id: string;
  content_id: string;
  social_account_id: string;
  caption: string | null;
  title: string | null;
  description: string | null;
  status: string;
  scheduled_at: string | null;
  content: { id: string; title: string; media_type: string; source_filename: string | null; category_id: string | null } | null;
  account: { id: string; platform: string; account_name: string; is_connected: boolean } | null;
};

export default function DeliveryReviewPage() {
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/content-platform-deliveries", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load delivery drafts.");
      setDeliveries(result.deliveries || []);
      setSelected([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load delivery drafts.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function approveSelected() {
    if (!selected.length || busy) return;
    const approved = deliveries.filter((item) => selected.includes(item.id));
    const summary = approved.map((item) =>
      `${item.content?.title || "Untitled"} → ${item.account?.account_name || item.account?.platform || "destination"}`
    ).join("\n");
    if (!window.confirm(
      `Approve ${selected.length} delivery draft(s)?\n\n${summary}\n\nApproval makes these eligible for the new publisher when it is enabled. Nothing will publish from this screen.`
    )) return;

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/content-platform-deliveries", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deliveryIds: selected }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not approve selected drafts.");
      setNotice(`${result.approvedCount} delivery draft(s) approved. No posts have been published.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not approve selected drafts.");
    } finally {
      setBusy(false);
    }
  }

  const drafts = deliveries.filter((item) => item.status === "draft");
  const allSelected = drafts.length > 0 && drafts.every((item) => selected.includes(item.id));

  return (
    <main className="min-h-screen bg-[#080b12] p-5 text-white md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm text-slate-500">BGameWorld / Auto-Pilot</p>
            <h1 className="mt-1 text-2xl font-bold">Instagram & YouTube review</h1>
            <p className="mt-2 text-sm text-slate-400">Review the same original content already scheduled for your Mr. Bean Facebook Page.</p>
          </div>
          <Link href="/" className="rounded-xl border border-white/10 px-4 py-2 text-sm text-slate-300 hover:bg-white/5">← Dashboard</Link>
        </div>

        <div className="rounded-2xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-100">
          Approval only. This screen does not publish posts. Facebook's existing Auto-Pilot remains unchanged.
        </div>

        {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">{error}</div>}
        {notice && <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-300">{notice}</div>}

        <section className="rounded-2xl border border-white/10 bg-[#111827] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Delivery drafts</h2>
              <p className="mt-1 text-xs text-slate-500">{drafts.length} awaiting approval · {deliveries.length} total shown</p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setSelected(allSelected ? [] : drafts.map((item) => item.id))} disabled={!drafts.length || busy} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 disabled:opacity-40">{allSelected ? "Clear selection" : "Select all drafts"}</button>
              <button onClick={approveSelected} disabled={!selected.length || busy} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">{busy ? "Approving…" : `Approve selected (${selected.length})`}</button>
            </div>
          </div>

          {loading ? <p className="py-10 text-center text-sm text-slate-400">Loading delivery drafts…</p> :
            deliveries.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No delivery drafts found. The schedule synchronizer must run first, and the database draft migration must be installed.</p> :
            <div className="mt-5 space-y-3">
              {deliveries.map((item) => (
                <article key={item.id} className="rounded-xl border border-white/10 bg-black/20 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      {item.status === "draft" && <input aria-label={`Select ${item.content?.title || "delivery"}`} type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} className="mt-1 h-4 w-4 accent-blue-500" />}
                      <div className="min-w-0">
                        <h3 className="font-medium">{item.content?.title || item.title || "Untitled content"}</h3>
                        <p className="mt-1 text-xs text-slate-400">{item.content?.source_filename || item.content?.media_type || "Original library media"} · {item.account?.account_name || item.account?.platform || "Unknown account"}</p>
                        {item.scheduled_at && <p className="mt-1 text-xs text-slate-500">Facebook schedule: {new Date(item.scheduled_at).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" })} WAT</p>}
                        {(item.caption || item.description) && <p className="mt-3 whitespace-pre-wrap text-sm text-slate-300">{item.caption || item.description}</p>}
                      </div>
                    </div>
                    <span className={`rounded-full px-3 py-1 text-xs capitalize ${item.status === "draft" ? "bg-amber-400/10 text-amber-300" : item.status === "ready" ? "bg-emerald-400/10 text-emerald-300" : "bg-white/10 text-slate-300"}`}>{item.status}</span>
                  </div>
                </article>
              ))}
            </div>
          }
          <button onClick={load} disabled={loading || busy} className="mt-5 rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 disabled:opacity-40">Refresh drafts</button>
        </section>
      </div>
    </main>
  );
}
