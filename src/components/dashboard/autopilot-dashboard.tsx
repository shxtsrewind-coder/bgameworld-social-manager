"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

type State = "planned" | "scheduled" | "processing" | "published" | "uncertain" | "failed" | "skipped";
type Kpis = {
  postedToday: number; postedLast7Days: number; leftToday: number;
  nextPost: { at: string; accountId: string; folderName: string } | null;
  accountsPosting: number; accountsConnected: number; needsAttention: number;
  audience?: { total: number | null; change1d: number | null; change7d: number | null; accounts: number };
};
type Growth = {
  followers: number | null; updatedAt: string | null; views: number | null; mediaCount: number | null;
  change1d: number | null; change7d: number | null; change30d: number | null;
  trackingSince: string | null; changeSinceStart: number | null; history: Array<{ date: string; followers: number }>;
};
type Timer = { tracking: boolean; lastRunAt: string | null; minutesSinceRun: number | null; healthy: boolean | null; lastSummary: Record<string, unknown> | null };
type AccountRow = { id: string; platform: string; name: string; connected: boolean; folders: string[]; postedToday: number; plannedToday: number; nextPostAt: string | null; lastPostedAt: string | null; lastPostLink: string | null; postsThisWeek?: number; audienceLabel?: string; growth?: Growth };
type FolderRow = { settingId: string; folderId: string; folderName: string; accountId: string; enabled: boolean; exhausted: boolean; dailyPosts: number; startTime: string; endTime: string; timezone: string; totalItems: number; posted: number; scheduled: number; remaining: number; daysLeft: number | null; nextPostAt: string | null; lastPublishedAt: string | null; skippedFailures: number; needsReview: number; lastError: string | null };
type PostRow = { key?: string; id?: string; at: string; state: State; accountId: string; folderName: string; title: string | null; mediaType: string | null; link: string | null; error: string | null };
type Attention = { level: "error" | "warning" | "info"; title: string; detail: string; action?: "auto-pilot" | "social-accounts" };
export type OverviewData = {
  generatedAt: string; timezone: string; kpis: Kpis; timer: Timer;
  accounts: AccountRow[]; folders: FolderRow[]; today: PostRow[]; recent: PostRow[]; attention: Attention[];
};

const TZ = "Africa/Lagos";
const PLATFORM: Record<string, { label: string; chip: string }> = {
  facebook: { label: "Facebook", chip: "bg-blue-500/15 text-blue-300" },
  instagram: { label: "Instagram", chip: "bg-pink-500/15 text-pink-300" },
  youtube: { label: "YouTube", chip: "bg-red-500/15 text-red-300" },
};
const STATE: Record<State, { label: string; badge: string }> = {
  published: { label: "Posted", badge: "bg-emerald-500/15 text-emerald-300" },
  scheduled: { label: "Booked", badge: "bg-blue-500/15 text-blue-300" },
  processing: { label: "Posting now", badge: "bg-blue-500/25 text-blue-200" },
  planned: { label: "Planned", badge: "bg-white/5 text-slate-300" },
  failed: { label: "Failed", badge: "bg-rose-500/15 text-rose-300" },
  uncertain: { label: "Check account", badge: "bg-amber-500/15 text-amber-300" },
  skipped: { label: "Skipped", badge: "bg-slate-500/15 text-slate-400" },
};

const dayKey = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
export function formatTime(iso: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}
export function formatWhen(iso: string) {
  const date = new Date(iso);
  const key = dayKey(date);
  const today = dayKey(new Date());
  const yesterday = dayKey(new Date(Date.now() - 864e5));
  const tomorrow = dayKey(new Date(Date.now() + 864e5));
  const prefix = key === today ? "Today" : key === yesterday ? "Yesterday" : key === tomorrow ? "Tomorrow"
    : new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(date);
  return `${prefix} ${formatTime(iso)}`;
}
function ago(minutes: number | null) {
  if (minutes === null) return "never";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

const fullNumber = (value: number) => new Intl.NumberFormat("en").format(value);
export function formatCount(value: number | null | undefined) {
  if (value === null || value === undefined) return "—";
  return Math.abs(value) < 10000 ? fullNumber(value) : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function Change({ label, value, pending }: { label: string; value: number | null; pending: string }) {
  const tone = value === null ? "text-slate-500" : value > 0 ? "text-emerald-300" : value < 0 ? "text-rose-300" : "text-slate-300";
  return <div className="rounded-lg bg-white/[0.04] px-2 py-1.5" title={value === null ? pending : `${value > 0 ? "+" : ""}${fullNumber(value)}`}>
    <p className="text-[10px] uppercase tracking-wider text-slate-500">{label}</p>
    <p className={`text-sm font-semibold ${tone}`}>{value === null ? "—" : `${value > 0 ? "+" : ""}${formatCount(value)}`}</p>
  </div>;
}

function Sparkline({ points }: { points: Array<{ date: string; followers: number }> }) {
  if (points.length < 2) return <div className="flex h-10 items-center text-[11px] text-slate-500">The trend line builds up day by day.</div>;
  const values = points.map((point) => point.followers);
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const width = 200, height = 40;
  const path = points.map((point, index) => `${(index / (points.length - 1)) * width},${height - 3 - ((point.followers - min) / span) * (height - 6)}`).join(" ");
  const up = values[values.length - 1] >= values[0];
  return <svg viewBox={`0 0 ${width} ${height}`} className="h-10 w-full" preserveAspectRatio="none" role="img" aria-label={`From ${fullNumber(values[0])} to ${fullNumber(values[values.length - 1])} over ${points.length} days`}>
    <polyline points={path} fill="none" stroke={up ? "#34d399" : "#fb7185"} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
  </svg>;
}

function GrowthSection({ accounts }: { accounts: AccountRow[] }) {
  const connected = accounts.filter((account) => account.connected);
  const hasHistory = connected.some((account) => account.growth?.change1d !== null && account.growth?.change1d !== undefined);
  return <Card title="Account growth" subtitle={!hasHistory ? "Counts are saved every hour. Daily, weekly and monthly changes fill in as the days pass." : "Followers and subscribers, updated every hour"}>
    {connected.length === 0 ? <p className="text-sm text-slate-400">Connect an account to start tracking its growth.</p> : <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {connected.map((account) => {
        const growth = account.growth;
        const pending = growth?.trackingSince ? `Tracking since ${growth.trackingSince}` : "Not tracked yet";
        return <div key={account.id} className="rounded-xl border border-white/5 bg-white/[0.03] p-4">
          <div className="flex items-center gap-2"><PlatformChip platform={account.platform} /><span className="min-w-0 flex-1 truncate text-sm font-medium">{account.name}</span></div>
          {!growth?.updatedAt ? <p className="mt-4 text-xs text-slate-400">The first count appears within the hour, after the next auto-posting run.</p> : <>
            <p className="mt-3 text-3xl font-bold" title={growth.followers === null ? undefined : fullNumber(growth.followers)}>{growth.followers === null ? "Hidden" : formatCount(growth.followers)}</p>
            <p className="text-xs text-slate-500">{growth.followers === null && account.platform === "youtube" ? "This channel hides its subscriber count" : account.audienceLabel ?? "followers"}</p>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <Change label="Today" value={growth.change1d} pending={pending} />
              <Change label="7 days" value={growth.change7d} pending={pending} />
              <Change label="30 days" value={growth.change30d} pending={pending} />
            </div>
            <div className="mt-3"><Sparkline points={growth.history} /></div>
            <p className="mt-2 text-xs text-slate-400">
              {account.postsThisWeek ?? 0} auto-post{account.postsThisWeek === 1 ? "" : "s"} this week
              {growth.mediaCount !== null ? ` · ${formatCount(growth.mediaCount)} ${account.platform === "youtube" ? "videos" : "posts"} on the account` : ""}
              {growth.views !== null ? ` · ${formatCount(growth.views)} views` : ""}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Updated {formatWhen(growth.updatedAt).toLowerCase()}{growth.trackingSince ? ` · tracking since ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${growth.trackingSince}T00:00:00Z`))}` : ""}</p>
          </>}
        </div>;
      })}
    </div>}
  </Card>;
}

/** Loads the dashboard data and refreshes it every minute. */
export function useAutopilotOverview(recent = 30) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      const response = await fetch(`/api/dashboard/overview?recent=${recent}`, { credentials: "same-origin", cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load the dashboard.");
      setData(result as OverviewData);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load the dashboard.");
    } finally {
      setLoading(false);
    }
  }, [recent]);

  useEffect(() => {
    const first = window.setTimeout(() => { void reload(); }, 0);
    const timer = window.setInterval(() => { void reload(); }, 60_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [reload]);

  return { data, loading, error, reload };
}

function PlatformChip({ platform }: { platform?: string }) {
  const info = PLATFORM[platform ?? ""] ?? { label: platform ?? "Account", chip: "bg-white/5 text-slate-300" };
  return <span className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold ${info.chip}`}>{info.label}</span>;
}

function StateBadge({ state }: { state: State }) {
  const info = STATE[state] ?? STATE.planned;
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${info.badge}`}>{info.label}</span>;
}

function Card({ title, subtitle, action, children, className = "" }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-white/10 bg-[#111827] p-5 ${className}`}>
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div><h3 className="font-semibold">{title}</h3>{subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}</div>
      {action}
    </div>
    {children}
  </section>;
}

function PostLine({ row, account, showDay }: { row: PostRow; account?: AccountRow; showDay?: boolean }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2.5">
    <span className={`${showDay ? "w-36" : "w-14"} shrink-0 font-mono text-sm text-slate-200`}>{showDay ? formatWhen(row.at) : formatTime(row.at)}</span>
    <PlatformChip platform={account?.platform} />
    <span className="min-w-0 flex-1 truncate text-sm">
      <span className="font-medium">{account?.name ?? "Account"}</span>
      <span className="text-slate-500"> · {row.folderName}{row.title ? ` · ${row.title}` : ""}</span>
    </span>
    {row.link && <a href={row.link} target="_blank" rel="noreferrer" className="text-xs text-blue-400 hover:text-blue-300">{account?.platform === "instagram" ? "Open profile ↗" : "View post ↗"}</a>}
    <StateBadge state={row.state} />
    {row.error && row.state !== "published" && <p className={`w-full text-xs text-slate-400 ${showDay ? "sm:pl-[9.75rem]" : "sm:pl-[4.25rem]"}`}>{row.error}</p>}
  </div>;
}

export function TimerPill({ timer }: { timer: Timer }) {
  if (!timer.tracking) return <span className="rounded-full bg-white/5 px-3 py-1 text-xs text-slate-400">Timer status not available yet</span>;
  const ok = timer.healthy !== false;
  return <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${ok ? "bg-emerald-500/10 text-emerald-300" : "bg-rose-500/15 text-rose-300"}`}>
    <span className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-400" : "bg-rose-400"}`} />
    {ok ? "Auto-posting running" : "Auto-posting stopped"} · last run {ago(timer.minutesSinceRun)}
  </span>;
}

export function AutopilotOverview({ data, loading, error, reload, onOpenAccounts }: {
  data: OverviewData | null; loading: boolean; error: string; reload: () => void; onOpenAccounts: () => void;
}) {
  const accountById = useMemo(() => new Map((data?.accounts ?? []).map((account) => [account.id, account])), [data]);
  if (loading && !data) return <p className="text-sm text-slate-400">Loading your auto-posting dashboard…</p>;
  if (!data) return <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">{error || "Could not load the dashboard."} <button type="button" onClick={reload} className="ml-2 underline">Try again</button></div>;

  const { kpis, timer } = data;
  const nextAccount = kpis.nextPost ? accountById.get(kpis.nextPost.accountId) : undefined;
  const nowMs = new Date(data.generatedAt).getTime();
  const nowIndex = data.today.findIndex((row) => new Date(row.at).getTime() > nowMs);
  const tiles: Array<{ label: string; value: string; note: string; tone?: string }> = [
    { label: "Posted today", value: String(kpis.postedToday), note: `${kpis.postedLast7Days} in the last 7 days` },
    { label: "Next post", value: kpis.nextPost ? formatTime(kpis.nextPost.at) : "—", note: kpis.nextPost ? `${nextAccount?.name ?? "Account"} · ${kpis.nextPost.folderName}` : "Nothing else planned today" },
    { label: "Still to go today", value: String(kpis.leftToday), note: "Booked or planned posts" },
    { label: "Accounts posting", value: `${kpis.accountsPosting}`, note: `${kpis.accountsConnected} connected in total` },
    { label: "Audience", value: formatCount(kpis.audience?.total ?? null), note: kpis.audience?.total === null || kpis.audience === undefined ? "Counts appear after the next run" : kpis.audience.change7d !== null ? `${kpis.audience.change7d >= 0 ? "+" : ""}${formatCount(kpis.audience.change7d)} in 7 days` : kpis.audience.change1d !== null ? `${kpis.audience.change1d >= 0 ? "+" : ""}${formatCount(kpis.audience.change1d)} since yesterday` : `Followers + subscribers on ${kpis.audience.accounts} account${kpis.audience.accounts === 1 ? "" : "s"}` },
    { label: "Needs attention", value: String(kpis.needsAttention), note: kpis.needsAttention ? "See the list below" : "All clear", tone: kpis.needsAttention ? "text-rose-300" : "text-emerald-300" },
  ];
  const actionButton = (item: Attention) => item.action === "auto-pilot"
    ? <Link href="/auto-pilot" className="shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-xs hover:bg-white/5">Open Auto-Pilot</Link>
    : item.action === "social-accounts"
      ? <button type="button" onClick={onOpenAccounts} className="shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-xs hover:bg-white/5">Social accounts</button>
      : null;

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 className="text-2xl font-bold">Auto-posting</h2>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <TimerPill timer={timer} />
          <span>Updated {formatTime(data.generatedAt)} · refreshes every minute</span>
          {error && <span className="text-amber-300">Couldn&apos;t refresh: {error}</span>}
        </div>
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={reload} className="rounded-xl border border-white/15 px-4 py-2.5 text-sm hover:bg-white/5">Refresh</button>
        <Link href="/auto-pilot" className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold hover:bg-blue-500">Upload &amp; schedule a folder</Link>
      </div>
    </div>

    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
      {tiles.map((tile) => <div key={tile.label} className="rounded-2xl border border-white/10 bg-[#111827] p-5">
        <p className="text-sm text-slate-400">{tile.label}</p>
        <p className={`mt-3 text-3xl font-bold ${tile.tone ?? ""}`}>{tile.value}</p>
        <p className="mt-2 truncate text-xs text-slate-500" title={tile.note}>{tile.note}</p>
      </div>)}
    </div>

    {data.attention.length > 0 && <Card title="Needs attention" subtitle="Things that stop or slow down auto-posting">
      <div className="space-y-2">
        {data.attention.map((item, index) => <div key={`${item.title}-${index}`} className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 ${item.level === "error" ? "border-rose-500/30 bg-rose-500/[0.06]" : item.level === "warning" ? "border-amber-500/30 bg-amber-500/[0.06]" : "border-white/10 bg-white/[0.03]"}`}>
          <div className="min-w-0 flex-1">
            <p className={`text-sm font-medium ${item.level === "error" ? "text-rose-200" : item.level === "warning" ? "text-amber-200" : "text-slate-200"}`}>{item.title}</p>
            <p className="mt-1 text-xs text-slate-400">{item.detail}</p>
          </div>
          {actionButton(item)}
        </div>)}
      </div>
    </Card>}

    <GrowthSection accounts={data.accounts} />

    <div className="grid gap-5 xl:grid-cols-3">
      <Card className="xl:col-span-2" title="Today's schedule" subtitle={`Every post for today in ${data.timezone} time. Posts are booked about an hour before they go out.`}>
        {data.today.length === 0 ? <p className="text-sm text-slate-400">Nothing is scheduled for today.</p> : <div className="space-y-2">
          {data.today.map((row, index) => <div key={row.key ?? row.id}>
            {index === nowIndex && <div className="my-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-blue-400"><span className="h-px flex-1 bg-blue-500/40" />Now {formatTime(data.generatedAt)}<span className="h-px flex-1 bg-blue-500/40" /></div>}
            <PostLine row={row} account={accountById.get(row.accountId)} />
          </div>)}
          {nowIndex === -1 && <div className="my-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-blue-400"><span className="h-px flex-1 bg-blue-500/40" />Now · done for today<span className="h-px flex-1 bg-blue-500/40" /></div>}
        </div>}
      </Card>

      <Card title="Accounts" subtitle="Where each account stands today" action={<button type="button" onClick={onOpenAccounts} className="text-xs text-blue-400 hover:text-blue-300">Manage →</button>}>
        {data.accounts.length === 0 ? <p className="text-sm text-slate-400">No accounts connected yet.</p> : <div className="space-y-3">
          {data.accounts.map((account) => <div key={account.id} className="rounded-xl border border-white/5 bg-white/[0.03] p-3">
            <div className="flex items-center gap-2">
              <PlatformChip platform={account.platform} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{account.name}</span>
              <span className={`h-2 w-2 shrink-0 rounded-full ${!account.connected ? "bg-rose-400" : account.folders.length ? "bg-emerald-400" : "bg-slate-500"}`} title={!account.connected ? "Disconnected" : account.folders.length ? "Auto-posting" : "Connected, not posting"} />
            </div>
            <p className="mt-2 text-xs text-slate-400">
              {!account.connected ? "Disconnected" : account.folders.length ? `Posting from ${account.folders.join(", ")}` : "Connected · not auto-posting"}
            </p>
            {account.folders.length > 0 && <p className="mt-1 text-xs text-slate-500">
              Today {account.postedToday}/{account.plannedToday} posted
              {account.nextPostAt ? ` · next ${formatWhen(account.nextPostAt).toLowerCase()}` : ""}
            </p>}
            {account.lastPostedAt && <p className="mt-1 text-xs text-slate-500">Last post {formatWhen(account.lastPostedAt).toLowerCase()}{account.lastPostLink && <> · <a href={account.lastPostLink} target="_blank" rel="noreferrer" className="text-blue-400 hover:text-blue-300">{account.platform === "instagram" ? "profile ↗" : "view ↗"}</a></>}</p>}
          </div>)}
        </div>}
      </Card>
    </div>

    <Card title="Folders and content left" subtitle="How far each account is through its folder, at its current pace" action={<Link href="/auto-pilot" className="text-xs text-blue-400 hover:text-blue-300">Change settings →</Link>}>
      {data.folders.length === 0 ? <p className="text-sm text-slate-400">No folders are linked to accounts yet. <Link href="/auto-pilot" className="text-blue-400 underline">Set one up</Link>.</p> : <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="text-xs text-slate-500"><tr>
            <th className="pb-2 font-medium">Folder → account</th><th className="pb-2 font-medium">Pace</th><th className="pb-2 font-medium">Progress</th><th className="pb-2 font-medium">Content left</th><th className="pb-2 font-medium">Next post</th><th className="pb-2 font-medium">Status</th>
          </tr></thead>
          <tbody>
            {[...data.folders].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.folderName.localeCompare(b.folderName)).map((folder) => {
              const account = accountById.get(folder.accountId);
              const percent = folder.totalItems ? Math.min(100, Math.round(folder.posted / folder.totalItems * 100)) : 0;
              const low = folder.enabled && !folder.exhausted && folder.daysLeft !== null && folder.daysLeft <= 3;
              return <tr key={folder.settingId} className={`border-t border-white/5 ${folder.enabled ? "" : "opacity-50"}`}>
                <td className="py-3 pr-3"><div className="flex items-center gap-2"><span className="font-medium">{folder.folderName}</span><span className="text-slate-500">→</span><PlatformChip platform={account?.platform} /><span className="truncate text-slate-300">{account?.name ?? "Account"}</span></div></td>
                <td className="py-3 pr-3 text-slate-300">{folder.dailyPosts}/day · {folder.startTime}–{folder.endTime}</td>
                <td className="py-3 pr-3"><div className="flex items-center gap-2"><div className="h-1.5 w-24 rounded-full bg-slate-800"><div className="h-1.5 rounded-full bg-blue-500" style={{ width: `${percent}%` }} /></div><span className="text-xs text-slate-400">{folder.posted}/{folder.totalItems}</span></div></td>
                <td className={`py-3 pr-3 ${folder.exhausted ? "text-amber-300" : low ? "text-amber-300" : "text-slate-300"}`}>{folder.exhausted ? "Used up" : `${folder.remaining} item${folder.remaining === 1 ? "" : "s"}${folder.daysLeft !== null ? ` · ~${folder.daysLeft} day${folder.daysLeft === 1 ? "" : "s"}` : ""}`}</td>
                <td className="py-3 pr-3 text-slate-300">{folder.nextPostAt ? formatWhen(folder.nextPostAt) : "—"}</td>
                <td className="py-3"><span className={`rounded-full px-2.5 py-1 text-xs ${!folder.enabled ? "bg-white/5 text-slate-400" : folder.exhausted ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300"}`}>{!folder.enabled ? "Off" : folder.exhausted ? "Paused: add files" : "On"}</span></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
    </Card>

    <Card title="Recent results" subtitle="Latest posts that went out, failed or were skipped">
      {data.recent.length === 0 ? <p className="text-sm text-slate-400">No posts yet.</p> : <div className="space-y-2">
        {data.recent.slice(0, 8).map((row) => <PostLine key={row.id} row={row} account={accountById.get(row.accountId)} showDay />)}
      </div>}
    </Card>
  </div>;
}

export function AutopilotHistory({ data, loading, error, reload }: { data: OverviewData | null; loading: boolean; error: string; reload: () => void }) {
  const [accountFilter, setAccountFilter] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const accountById = useMemo(() => new Map((data?.accounts ?? []).map((account) => [account.id, account])), [data]);
  if (loading && !data) return <p className="mt-6 text-sm text-slate-400">Loading publishing history…</p>;
  if (!data) return <p className="mt-6 text-sm text-rose-300">{error || "Could not load publishing history."} <button type="button" onClick={reload} className="underline">Try again</button></p>;
  const rows = data.recent.filter((row) => (!accountFilter || row.accountId === accountFilter) && (!stateFilter || row.state === stateFilter));
  const counts = data.recent.reduce<Record<string, number>>((all, row) => ({ ...all, [row.state]: (all[row.state] ?? 0) + 1 }), {});

  return <div className="mt-6 space-y-4">
    <div className="flex flex-wrap items-center gap-3">
      <select aria-label="Account" value={accountFilter} onChange={(event) => setAccountFilter(event.target.value)} className="rounded-xl border border-white/10 bg-[#0b1220] px-3 py-2 text-sm">
        <option value="">All accounts</option>
        {data.accounts.map((account) => <option key={account.id} value={account.id}>{PLATFORM[account.platform]?.label ?? account.platform} · {account.name}</option>)}
      </select>
      <select aria-label="Result" value={stateFilter} onChange={(event) => setStateFilter(event.target.value)} className="rounded-xl border border-white/10 bg-[#0b1220] px-3 py-2 text-sm">
        <option value="">All results</option>
        {(["published", "failed", "uncertain", "skipped"] as State[]).map((state) => <option key={state} value={state}>{STATE[state].label} ({counts[state] ?? 0})</option>)}
      </select>
      <button type="button" onClick={reload} className="rounded-xl border border-white/15 px-3 py-2 text-sm hover:bg-white/5">Refresh</button>
      <span className="text-xs text-slate-500">Showing {rows.length} of the latest {data.recent.length} results</span>
    </div>
    {rows.length === 0 ? <p className="text-sm text-slate-400">No results match these filters.</p> : <div className="space-y-2">
      {rows.map((row) => <PostLine key={row.id} row={row} account={accountById.get(row.accountId)} showDay />)}
    </div>}
  </div>;
}

export function AutopilotStatusCard({ data }: { data: OverviewData | null }) {
  if (!data) return <div className="mt-auto rounded-xl border border-white/10 bg-white/[0.03] p-4"><p className="text-sm font-semibold">Auto-posting</p><p className="mt-2 text-xs text-slate-500">Loading…</p></div>;
  const ok = data.timer.healthy !== false;
  return <div className="mt-auto rounded-xl border border-white/10 bg-white/[0.03] p-4">
    <div className="flex items-center gap-2">
      <span className={`h-2 w-2 rounded-full ${!data.timer.tracking ? "bg-slate-500" : ok ? "bg-emerald-400" : "bg-rose-400"}`} />
      <p className="text-sm font-semibold">Auto-posting {!data.timer.tracking ? "" : ok ? "running" : "stopped"}</p>
    </div>
    <p className="mt-2 text-xs text-slate-400">{data.kpis.accountsPosting} account{data.kpis.accountsPosting === 1 ? "" : "s"} posting · {data.kpis.postedToday} posted today</p>
    <p className="mt-1 text-xs text-slate-500">{data.kpis.nextPost ? `Next post ${formatTime(data.kpis.nextPost.at)}` : "No more posts today"}</p>
    {data.kpis.needsAttention > 0 && <p className="mt-2 text-xs font-medium text-rose-300">{data.kpis.needsAttention} need{data.kpis.needsAttention === 1 ? "s" : ""} attention</p>}
  </div>;
}
