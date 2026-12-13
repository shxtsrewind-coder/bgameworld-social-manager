"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FolderUploader } from "@/components/folder-uploader";

type Folder = { id: string; name: string; user_id: string | null; uploadable: boolean; media: { videos: number; images: number } };
type Account = { id: string; platform: string; account_name: string; is_connected: boolean };
type Status = { totalItems: number; posted: number; scheduled: number; lastPublishedAt: string | null; skippedFailures: number; needsReview: number; lastError: string | null };
type Setting = { id: string; category_id: string; social_account_id: string; daily_posts: number; posting_time: string; window_end_time: string; timezone: string; enabled: boolean; exhausted_at: string | null; next_post_at: string | null; status: Status };
type Draft = { selected: boolean; dailyPosts: number; startTime: string; endTime: string; timezone: string };

const TIMEZONES = ["Africa/Lagos", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles", "UTC"];
const DEFAULT_DRAFT: Draft = { selected: false, dailyPosts: 3, startTime: "08:00", endTime: "22:00", timezone: "Africa/Lagos" };

const platformName = (value: string) => value === "youtube" ? "YouTube" : value === "instagram" ? "Instagram" : value === "facebook" ? "Facebook" : value;
const platformColor = (value: string) => value === "youtube" ? "bg-red-500/15 text-red-300" : value === "instagram" ? "bg-pink-500/15 text-pink-300" : "bg-blue-500/15 text-blue-300";

function toMinutes(time: string) { return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)); }
function fromMinutes(total: number) { return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`; }

/** Same spacing rule as the server: first post at the start, last at the end. */
function postingTimes(count: number, start: string, end: string) {
  const first = toMinutes(start), last = toMinutes(end);
  if (count <= 1 || last <= first) return [start];
  return Array.from({ length: count }, (_, i) => fromMinutes(Math.round(first + i * (last - first) / (count - 1))));
}

function describeTimes(draft: Draft) {
  const times = postingTimes(draft.dailyPosts, draft.startTime, draft.endTime);
  if (times.length <= 6) return `Posts at ${times.slice(0, -1).join(", ")}${times.length > 1 ? " and " : ""}${times[times.length - 1]}`;
  const gap = Math.round((toMinutes(draft.endTime) - toMinutes(draft.startTime)) / (times.length - 1));
  const gapText = gap >= 60 ? `${Math.floor(gap / 60)}h${gap % 60 ? ` ${gap % 60}m` : ""}` : `${gap} min`;
  return `${times.length} posts from ${times[0]} to ${times[times.length - 1]}, about every ${gapText}`;
}

function formatWhen(iso: string, timezone: string) {
  const date = new Date(iso);
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  const today = day(new Date());
  const tomorrow = day(new Date(Date.now() + 24 * 60 * 60 * 1000));
  if (day(date) === today) return `today at ${time}`;
  if (day(date) === tomorrow) return `tomorrow at ${time}`;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", day: "numeric", month: "short" }).format(date)} at ${time}`;
}

export default function FolderAutoPilotPage() {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [settings, setSettings] = useState<Setting[]>([]);
  const [folderId, setFolderId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const load = useCallback(async (selectFolderId?: string) => {
    const response = await fetch("/api/folder-account-autopilot/settings", { credentials: "same-origin", cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load Auto-Pilot.");
    setFolders(data.folders ?? []);
    setAccounts(data.accounts ?? []);
    setSettings(data.settings ?? []);
    setFolderId((current) => selectFolderId ?? (current || (data.folders ?? [])[0]?.id || ""));
  }, []);

  useEffect(() => {
    let active = true;
    // Deferred so the first load never sets state during the effect itself.
    const timer = window.setTimeout(() => {
      load().catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Could not load Auto-Pilot."); })
        .finally(() => { if (active) setLoading(false); });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [load]);

  const folder = folders.find((item) => item.id === folderId);
  const saved = (accountId: string) => settings.find((item) => item.category_id === folderId && item.social_account_id === accountId);

  function draftFor(account: Account): Draft {
    if (drafts[account.id]) return drafts[account.id];
    const setting = saved(account.id);
    if (!setting) return DEFAULT_DRAFT;
    return { selected: setting.enabled, dailyPosts: setting.daily_posts, startTime: setting.posting_time, endTime: setting.window_end_time, timezone: setting.timezone };
  }

  function update(account: Account, patch: Partial<Draft>) {
    setSuccess("");
    setDrafts((old) => ({ ...old, [account.id]: { ...draftFor(account), ...patch } }));
  }

  function chooseFolder(id: string) {
    setFolderId(id); setDrafts({}); setError(""); setSuccess("");
  }

  const selected = accounts.filter((account) => draftFor(account).selected);
  const wasOn = settings.some((item) => item.category_id === folderId && item.enabled);

  async function save() {
    setError(""); setSuccess("");
    for (const account of selected) {
      const draft = draftFor(account);
      if (!Number.isInteger(draft.dailyPosts) || draft.dailyPosts < 1 || draft.dailyPosts > 50) { setError(`${account.account_name}: posts per day must be from 1 to 50.`); return; }
      if (draft.dailyPosts > 1 && draft.endTime <= draft.startTime) { setError(`${account.account_name}: the last post time must be later than the first.`); return; }
    }
    setSaving(true);
    try {
      const response = await fetch("/api/folder-account-autopilot/settings", {
        method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId,
          accounts: selected.map((account) => {
            const draft = draftFor(account);
            // With one post a day only the first time is used.
            const endTime = draft.dailyPosts <= 1 && draft.endTime < draft.startTime ? draft.startTime : draft.endTime;
            return { socialAccountId: account.id, dailyPosts: draft.dailyPosts, startTime: draft.startTime, endTime, timezone: draft.timezone };
          }),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save.");
      await load(folderId);
      setDrafts({});
      setSuccess(data.enabled
        ? `Auto-posting is on for ${data.enabled} account${data.enabled === 1 ? "" : "s"}. Posts go out on their own at the times shown below.`
        : "Auto-posting is off for this folder.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  const folderLabel = (item: Folder) => {
    const on = settings.filter((setting) => setting.category_id === item.id && setting.enabled).length;
    return `${item.name} (${item.media.videos} videos, ${item.media.images} images)${on ? ` · posting to ${on}` : ""}`;
  };

  return <main className="min-h-screen bg-[#080d18] px-5 py-8 text-white md:px-10">
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="text-sm text-slate-400 hover:text-white">← Dashboard</Link>
      <div className="mt-6">
        <p className="text-xs font-semibold uppercase tracking-[.2em] text-emerald-400">BGameWorld · Auto-Pilot</p>
        <h1 className="mt-2 text-3xl font-bold">Auto-post a folder</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-400">Upload a folder, pick the accounts it should post to and how many posts a day. Each account works through the folder on its own and stops when everything has been posted.</p>
      </div>

      {error && <div role="alert" className="mt-6 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</div>}

      {loading ? <p className="mt-10 text-slate-400">Loading your folders and accounts…</p> : <>
        <section className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">1. Choose or upload a folder</h2>
          {folders.length > 0 && <select aria-label="Folder" value={folderId} onChange={(event) => chooseFolder(event.target.value)} className="mt-3 w-full rounded-xl border border-white/10 bg-[#111827] px-4 py-3 text-white">
            {folders.map((item) => <option key={item.id} value={item.id}>{folderLabel(item)}</option>)}
          </select>}
          {!folders.length && <p className="mt-2 text-sm text-slate-400">You don&apos;t have any folders yet. Upload one from your computer to start.</p>}
          <div className="mt-4">
            <FolderUploader
              folders={folders.filter((item) => item.uploadable)}
              targetFolder={folder?.uploadable ? { id: folder.id, name: folder.name } : null}
              onFolderReady={async (ready) => { await load(ready.id); setDrafts({}); }}
              onUploaded={async () => { await load(); }}
            />
          </div>
        </section>

        {folder && <section className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">2. Choose accounts and posts per day</h2>
          <p className="mt-1 text-xs text-slate-400">Posts are spread evenly between the first and last time. Each account keeps its own place in the folder.</p>
          {!accounts.length ? <p className="mt-4 text-sm text-amber-300">No connected accounts yet. <Link href="/" className="underline">Connect Facebook, Instagram or YouTube on the dashboard</Link> first.</p> : <div className="mt-4 space-y-3">
            {accounts.map((account) => {
              const draft = draftFor(account);
              const setting = saved(account.id);
              const youtube = account.platform === "youtube";
              const live = setting?.enabled && draft.selected;
              return <div key={account.id} className={`rounded-xl border p-4 ${draft.selected ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/10 bg-[#0b1220]"}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-3">
                    <input type="checkbox" checked={draft.selected} onChange={(event) => update(account, { selected: event.target.checked })} className="h-4 w-4 accent-emerald-500" />
                    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${platformColor(account.platform)}`}>{platformName(account.platform)}</span>
                    <span className="font-medium">{account.account_name}</span>
                  </label>
                  {setting?.enabled && <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">Auto-posting on</span>}
                </div>

                {draft.selected && <>
                  <div className="mt-4 grid gap-3 sm:grid-cols-4">
                    <label className="text-xs text-slate-400">Posts per day<input type="number" min={1} max={50} value={draft.dailyPosts} onChange={(event) => update(account, { dailyPosts: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white" /></label>
                    <label className="text-xs text-slate-400">First post<input type="time" value={draft.startTime} onChange={(event) => update(account, { startTime: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white" /></label>
                    <label className="text-xs text-slate-400">Last post<input type="time" value={draft.endTime} disabled={draft.dailyPosts <= 1} onChange={(event) => update(account, { endTime: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white disabled:opacity-40" /></label>
                    <label className="text-xs text-slate-400">Timezone<select value={draft.timezone} onChange={(event) => update(account, { timezone: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white">{[...new Set([draft.timezone, ...TIMEZONES])].map((zone) => <option key={zone} value={zone}>{zone}</option>)}</select></label>
                  </div>
                  <p className="mt-3 text-xs text-slate-300">{describeTimes(draft)} ({draft.timezone}).</p>
                  {youtube && <p className="mt-1 text-xs text-slate-500">YouTube takes videos only; images in this folder are skipped for this account ({folder.media.videos} videos available).</p>}
                </>}

                {live && setting && <div className="mt-3 space-y-1 border-t border-white/10 pt-3 text-xs">
                  <p className="text-slate-300">Posted {setting.status.posted} of {setting.status.totalItems} {youtube ? "videos" : "items"}{setting.next_post_at ? ` · next post ${formatWhen(setting.next_post_at, setting.timezone)}` : ""}{setting.status.lastPublishedAt ? ` · last posted ${formatWhen(setting.status.lastPublishedAt, setting.timezone)}` : ""}</p>
                  {setting.exhausted_at && (setting.status.totalItems === 0
                    ? <p className="text-amber-300">This folder has nothing this account can post yet{youtube ? " (YouTube needs videos)" : ""}. Add files and it will start automatically.</p>
                    : <p className="text-amber-300">Everything in this folder has been posted (or is scheduled) here. Add more files to the folder and it will carry on automatically.</p>)}
                  {setting.status.skippedFailures > 0 && <p className="text-amber-300">{setting.status.skippedFailures} item{setting.status.skippedFailures === 1 ? "" : "s"} failed 3 times and {setting.status.skippedFailures === 1 ? "was" : "were"} skipped.</p>}
                  {setting.status.needsReview > 0 && <p className="text-amber-300">{setting.status.needsReview} post{setting.status.needsReview === 1 ? "" : "s"} may or may not have gone out. Check the account; {setting.status.needsReview === 1 ? "it won't" : "they won't"} be retried automatically.</p>}
                  {setting.status.lastError && <p className="text-rose-300">Last problem: {setting.status.lastError}</p>}
                </div>}
              </div>;
            })}
          </div>}
        </section>}

        {folder && accounts.length > 0 && <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-5">
          <p className="max-w-lg text-xs text-slate-300">{selected.length ? `${folder.name} will post to ${selected.length} account${selected.length === 1 ? "" : "s"}. Untick an account to stop posting there.` : wasOn ? "No accounts ticked: saving switches auto-posting off for this folder." : "Tick at least one account above."}</p>
          <button type="button" onClick={save} disabled={saving || (!selected.length && !wasOn)} className="rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-black hover:bg-emerald-400 disabled:opacity-50">
            {saving ? "Saving…" : selected.length ? (wasOn ? "Save changes" : "Start auto-posting") : "Stop auto-posting"}
          </button>
        </div>}
        {success && <div role="status" className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">{success}</div>}
      </>}
    </div>
  </main>;
}
