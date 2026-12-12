"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

type Folder = { id: string; name: string; user_id: string | null; media: { videos: number; images: number } };
type Account = { id: string; platform: string; account_name: string; is_connected: boolean };
type Setting = { id: string; category_id: string; social_account_id: string; daily_videos: number; daily_images: number; posting_time: string; timezone: string; enabled: boolean };
type Draft = { selected: boolean; dailyVideos: number; dailyImages: number; postingTime: string; timezone: string; enabled: boolean };

const platformName = (value: string) => value === "youtube" ? "YouTube" : value === "instagram" ? "Instagram" : value === "facebook" ? "Facebook" : value;

export default function FolderAccountAutoPilotPage() {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [settings, setSettings] = useState<Setting[]>([]);
  const [folderId, setFolderId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/folder-account-autopilot/settings", { credentials: "same-origin", cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load Auto-Pilot setup.");
        if (!active) return;
        setFolders(data.folders ?? []);
        setAccounts(data.accounts ?? []);
        setSettings(data.settings ?? []);
        setFolderId((data.folders ?? [])[0]?.id ?? "");
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Could not load setup."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const folder = folders.find(item => item.id === folderId);
  const selectedAccounts = useMemo(() => accounts.filter(account => drafts[account.id]?.selected), [accounts, drafts]);

  function update(account: Account, patch: Partial<Draft>) {
    const saved = settings.find(item => item.category_id === folderId && item.social_account_id === account.id);
    const current = drafts[account.id] ?? {
      selected: Boolean(saved),
      dailyVideos: saved?.daily_videos ?? (account.platform === "youtube" ? 3 : 0),
      dailyImages: saved?.daily_images ?? 0,
      postingTime: saved?.posting_time?.slice(0, 5) ?? "08:00",
      timezone: saved?.timezone ?? "Africa/Lagos",
      enabled: saved?.enabled ?? false,
    };
    setDrafts(old => ({ ...old, [account.id]: { ...current, ...patch } }));
  }

  function value(account: Account): Draft {
    const saved = settings.find(item => item.category_id === folderId && item.social_account_id === account.id);
    return drafts[account.id] ?? {
      selected: Boolean(saved),
      dailyVideos: saved?.daily_videos ?? (account.platform === "youtube" ? 3 : 0),
      dailyImages: saved?.daily_images ?? 0,
      postingTime: saved?.posting_time?.slice(0, 5) ?? "08:00",
      timezone: saved?.timezone ?? "Africa/Lagos",
      enabled: saved?.enabled ?? false,
    };
  }

  async function save() {
    setSaving(true); setError(""); setSuccess("");
    try {
      const payload = accounts.filter(account => value(account).selected).map(account => {
        const draft = value(account);
        return { categoryId: folderId, socialAccountId: account.id, dailyVideos: draft.dailyVideos, dailyImages: account.platform === "youtube" ? 0 : draft.dailyImages, postingTime: draft.postingTime, timezone: draft.timezone, enabled: draft.enabled };
      });
      const response = await fetch("/api/folder-account-autopilot/settings", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: payload }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save settings.");
      setSuccess(`Saved ${data.saved} account configuration(s). Auto-Pilot only runs where you switch it on.`);
      const refreshed = await fetch("/api/folder-account-autopilot/settings", { credentials: "same-origin", cache: "no-store" }).then(r => r.json());
      setSettings(refreshed.settings ?? []);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save settings."); }
    finally { setSaving(false); }
  }

  return <main className="min-h-screen bg-[#080d18] px-5 py-8 text-white md:px-10">
    <div className="mx-auto max-w-5xl">
      <Link href="/" className="text-sm text-slate-400 hover:text-white">← Dashboard</Link>
      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-[.2em] text-emerald-400">BGameWorld · Auto-Pilot</p><h1 className="mt-2 text-3xl font-bold">Folder-to-account scheduler</h1><p className="mt-2 max-w-2xl text-sm text-slate-400">Choose an existing folder, attach connected social accounts, and set a separate daily media quota and posting time for each account.</p></div>
        <Link href="/shared-media" className="rounded-xl border border-white/15 px-4 py-2.5 text-sm hover:bg-white/5">Browse media folders</Link>
      </div>

      {error && <div className="mt-6 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</div>}
      {success && <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">{success}</div>}

      {loading ? <p className="mt-10 text-slate-400">Loading your folders and connected accounts…</p> : <>
        <section className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <label className="text-sm font-semibold" htmlFor="folder">1. Select an existing content folder</label>
          <select id="folder" value={folderId} onChange={event => { setFolderId(event.target.value); setDrafts({}); }} className="mt-3 w-full rounded-xl border border-white/10 bg-[#111827] px-4 py-3 text-white">
            {folders.map(item => <option key={item.id} value={item.id}>{item.name}{item.user_id === null ? " · shared folder" : ""}</option>)}
          </select>
          {folder && <p className="mt-3 text-xs text-slate-400">Available media: {folder.media.videos} videos · {folder.media.images} images. This uses the original folder; no media is duplicated.</p>}
          {!folders.length && <p className="mt-3 text-sm text-amber-300">No existing folders were found. Create or upload a folder in the shared media library first.</p>}
        </section>

        <section className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">2. Attach accounts and set independent quotas</h2><p className="mt-1 text-xs text-slate-400">Each selected account gets its own content rotation. Facebook usage does not consume Instagram or YouTube content.</p></div><span className="text-xs text-slate-400">{selectedAccounts.length} selected</span></div>
          {!accounts.length ? <p className="mt-5 text-sm text-amber-300">No connected social accounts found. Connect accounts from Social accounts first.</p> : <div className="mt-4 space-y-3">
            {accounts.map(account => {
              const draft = value(account);
              const youtube = account.platform === "youtube";
              return <div key={account.id} className="rounded-xl border border-white/10 bg-[#0b1220] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-3 font-medium"><input type="checkbox" checked={draft.selected} onChange={event => update(account, { selected: event.target.checked })} className="h-4 w-4 accent-emerald-500" /><span>{platformName(account.platform)}</span><span className="text-sm text-slate-400">{account.account_name}</span></label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={draft.enabled} disabled={!draft.selected} onChange={event => update(account, { enabled: event.target.checked })} className="accent-emerald-500" /> Enable Auto-Pilot</label>
                </div>
                {draft.selected && <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="text-xs text-slate-400">Videos per day<input type="number" min="0" max="50" value={draft.dailyVideos} onChange={event => update(account, { dailyVideos: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Images per day<input type="number" min="0" max="50" disabled={youtube} value={youtube ? 0 : draft.dailyImages} onChange={event => update(account, { dailyImages: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white disabled:opacity-40" /></label>
                  <label className="text-xs text-slate-400">Daily posting time<input type="time" value={draft.postingTime} onChange={event => update(account, { postingTime: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Timezone<select value={draft.timezone} onChange={event => update(account, { timezone: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-[#111827] px-3 py-2 text-sm text-white"><option value="Africa/Lagos">Africa/Lagos (WAT)</option><option value="UTC">UTC</option><option value="America/New_York">America/New_York</option><option value="Europe/London">Europe/London</option></select></label>
                </div>}
                {youtube && draft.selected && <p className="mt-2 text-xs text-slate-500">YouTube is video-only; image quota is locked to zero.</p>}
              </div>;
            })}
          </div>}
        </section>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-5">
          <p className="max-w-xl text-xs text-slate-300">Saving settings does not publish anything immediately. Only accounts explicitly enabled here will be eligible when the database migration and scheduler are activated.</p>
          <button type="button" onClick={save} disabled={saving || !folderId || !accounts.length} className="rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-black hover:bg-emerald-400 disabled:opacity-50">{saving ? "Saving…" : "Save folder Auto-Pilot settings"}</button>
        </div>
      </>}
    </div>
  </main>;
}
