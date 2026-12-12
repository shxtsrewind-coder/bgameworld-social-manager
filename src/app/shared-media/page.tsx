"use client";

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import * as tus from "tus-js-client";
import { createClient } from "@/lib/supabase/client";

type UploadItem = { id: string; file: File; folderId: string | null; progress: number; status: "ready" | "uploading" | "complete" | "failed"; message: string };
type Folder = { id: string; parent_id: string | null; name: string };
type Account = { id: string; platform: string; account_name: string; is_connected: boolean };
type Assignment = { folder_id: string; social_account_id: string; enabled: boolean };
type Asset = { id: string; original_filename: string; title: string | null; media_type: string; mime_type: string; file_size_bytes: number; folder_id: string | null; folderName?: string | null; previewUrl: string | null; source: "shared" | "legacy"; legacyStatus?: string };
type LibraryFolder = { key: string; name: string; count: number; videos: number; images: number };

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".mp4", ".mov", ".m4v", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".avif"];

export default function SharedMediaPage() {
  const supabase = createClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedAssets, setSelectedAssets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [selectedFolder, setSelectedFolder] = useState("");
  const [activeLibraryFolder, setActiveLibraryFolder] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const libraryFolders: LibraryFolder[] = Array.from(assets.reduce((groups, asset) => {
    const key = asset.source === "legacy" ? `legacy:${asset.folder_id || "uncategorized"}` : `shared:${asset.folder_id || "unorganized"}`;
    const name = asset.source === "legacy" ? (asset.folderName || "Original library") : (asset.folder_id ? folders.find((folder) => folder.id === asset.folder_id)?.name || "Saved folder" : "Unorganized");
    const current = groups.get(key) || { key, name, count: 0, videos: 0, images: 0 };
    current.count += 1;
    if (asset.media_type === "video") current.videos += 1; else if (asset.media_type === "image") current.images += 1;
    groups.set(key, current);
    return groups;
  }, new Map<string, LibraryFolder>()).values()).sort((a, b) => a.name.localeCompare(b.name));
  const visibleAssets = activeLibraryFolder ? assets.filter((asset) => (asset.source === "legacy" ? `legacy:${asset.folder_id || "uncategorized"}` : `shared:${asset.folder_id || "unorganized"}`) === activeLibraryFolder) : [];

  async function loadFolders() {
    const response = await fetch("/api/media-folders", { credentials: "same-origin" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load folders.");
    setFolders(result.folders || []);
    setAccounts(result.accounts || []);
    setAssignments(result.assignments || []);
    if (selectedFolder) setSelectedAccountIds((result.assignments || []).filter((a: Assignment) => a.folder_id === selectedFolder && a.enabled).map((a: Assignment) => a.social_account_id));
  }
  async function loadAssets() {
    const response = await fetch("/api/shared-media/assets", { credentials: "same-origin" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load existing media.");
    setAssets(result.assets || []);
    setSelectedAssets((current) => current.filter((id) => (result.assets || []).some((asset: Asset) => asset.id === id && asset.source === "shared")));
  }
  async function refreshWorkspace() { await Promise.all([loadFolders(), loadAssets()]); }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshWorkspace().catch((e) => setError(e instanceof Error ? e.message : "Could not load your library."));
    }, 0);

    return () => window.clearTimeout(timer);
  }, []);

  async function organizeSelectedMedia() {
    if (!selectedFolder || !selectedAssets.length || folderBusy) return;
    setFolderBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/shared-media/assets", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folderId: selectedFolder, assetIds: selectedAssets }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not add media to folder.");
      setSelectedAssets([]);
      await loadAssets();
      setNotice(`${result.movedCount} existing file(s) added to ${folders.find((f) => f.id === selectedFolder)?.name || "the folder"}.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not organize media."); }
    finally { setFolderBusy(false); }
  }

  function update(id: string, changes: Partial<UploadItem>) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item));
  }
  async function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    setError(""); setNotice("");
    if (!files.length) return;
    const relative = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    const folderName = relative.split("/")[0]?.trim();
    let folderId: string | null = null;
    if (folderName) {
      try {
        const existing = folders.find((folder) => folder.name.toLowerCase() === folderName.toLowerCase() && folder.parent_id === null);
        if (existing) folderId = existing.id;
        else {
          const response = await fetch("/api/media-folders", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: folderName }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Could not create the uploaded folder.");
          folderId = result.folder.id;
          await loadFolders();
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not prepare the folder upload.");
        return;
      }
    }
    const additions: UploadItem[] = files.map((file) => {
      const supported = ALLOWED_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));
      const tooLarge = file.size > MAX_FILE_SIZE;
      return { id: crypto.randomUUID(), file, folderId, progress: 0, status: "ready", message: !supported ? "Unsupported file type" : tooLarge ? "File exceeds 50 MB" : folderName ? "Ready · " + folderName : "Ready to upload" };
    });
    setItems((current) => [...current, ...additions]);
    if (folderId) setNotice("Folder " + folderName + " selected. Files will be stored there; no social accounts are linked.");
  }
  async function freshAccessToken() {
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session) throw new Error("Your session has expired. Please sign in again.");
    if (session.expires_at && session.expires_at * 1000 < Date.now() + 120_000) {
      const { data: { session: refreshed }, error } = await supabase.auth.refreshSession();
      if (error || !refreshed) throw new Error("Could not refresh your login. Please sign in again.");
      return refreshed.access_token;
    }
    return session.access_token;
  }
  async function uploadOne(item: UploadItem) {
    const initResponse = await fetch("/api/shared-media/upload/init", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: item.file.name, fileSize: item.file.size }) });
    const init = await initResponse.json();
    if (!initResponse.ok) throw new Error(init.error || "Could not prepare upload.");
    const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!projectUrl || !publishableKey) throw new Error("Supabase upload configuration is missing.");
    const projectId = new URL(projectUrl).hostname.split(".")[0];
    await new Promise<void>((resolve, reject) => {
      const upload = new tus.Upload(item.file, {
        endpoint: `https://${projectId}.storage.supabase.co/storage/v1/upload/resumable`,
        retryDelays: [0, 3000, 5000, 10000, 20000],
        headers: { apikey: publishableKey },
        onBeforeRequest: async (request) => { request.setHeader("authorization", `Bearer ${await freshAccessToken()}`); request.setHeader("apikey", publishableKey); },
        uploadDataDuringCreation: true, removeFingerprintOnSuccess: true, chunkSize: 6 * 1024 * 1024,
        metadata: { bucketName: init.bucket, objectName: init.storagePath, contentType: init.mimeType, cacheControl: "3600" },
        onError: reject,
        onProgress: (sent, total) => update(item.id, { status: "uploading", progress: Math.round(sent / total * 100), message: "Uploading original file…" }),
        onSuccess: () => resolve(),
      });
      upload.findPreviousUploads().then((previous) => { if (previous.length) upload.resumeFromPreviousUpload(previous[0]); upload.start(); }).catch(reject);
    });
    const completeResponse = await fetch("/api/shared-media/upload/complete", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assetId: init.assetId, filename: item.file.name, folderId: item.folderId }) });
    const complete = await completeResponse.json();
    if (!completeResponse.ok) throw new Error(complete.error || "Uploaded, but library registration failed.");
  }
  async function startUploads() {
    if (busy) return;
    const ready = items.filter((item) => item.status === "ready" || item.status === "failed");
    const valid = ready.filter((item) => item.file.size > 0 && item.file.size <= MAX_FILE_SIZE && ALLOWED_EXTENSIONS.some((ext) => item.file.name.toLowerCase().endsWith(ext)));
    if (!valid.length) { setError("Choose at least one supported file under 50 MB."); return; }
    setBusy(true); setError(""); setNotice("");
    let completed = 0, failed = 0;
    for (const item of valid) {
      update(item.id, { status: "uploading", progress: 0, message: "Preparing secure upload…" });
      try { await uploadOne(item); update(item.id, { status: "complete", progress: 100, message: "Saved to shared library" }); completed++; }
      catch (e) { update(item.id, { status: "failed", message: e instanceof Error ? e.message : "Upload failed" }); failed++; }
    }
    setNotice(`${completed} uploaded successfully${failed ? `; ${failed} need attention` : ""}.`);
    setBusy(false);
    await loadAssets().catch(() => undefined);
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10 text-white">
      <div className="mb-8">
        <p className="text-sm font-medium uppercase tracking-[0.22em] text-emerald-400">Content workspace</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Shared media library</h1>
        <p className="mt-2 max-w-2xl text-sm text-white/60">Upload and store your content in folders. This library is independent of your social accounts.</p>
      </div>

      <section className="mb-6 rounded-2xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="text-lg font-medium">Your saved folders</h2>
        <p className="mt-1 text-sm text-white/55">Create folders or upload a folder from your computer. Account connections are managed separately.</p>

        <div className="mt-4">
          <label className="text-sm text-white/70">Selected folder</label>
          <select value={selectedFolder} onChange={(e) => { const id=e.target.value; setSelectedFolder(id); setSelectedAssets([]); setSelectedAccountIds(assignments.filter((a) => a.folder_id === id && a.enabled).map((a) => a.social_account_id)); }} className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-sm text-white">
            <option value="">Choose a folder</option>{folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </div>
        <div className="mt-5 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="font-medium">Link this folder to accounts</h3><p className="mt-1 text-xs text-white/50">Choose the connected accounts that should receive content from this folder.</p></div>
            <button type="button" disabled={!selectedFolder || folderBusy} onClick={async () => {
              if (!selectedFolder || folderBusy) return;
              setFolderBusy(true); setError(""); setNotice("");
              try {
                const response = await fetch("/api/media-folders", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folderId: selectedFolder, accountIds: selectedAccountIds }) });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || "Could not link accounts to this folder.");
                await loadFolders();
                setNotice("Folder account links saved. No posts have been published.");
              } catch (e) { setError(e instanceof Error ? e.message : "Could not save account links."); }
              finally { setFolderBusy(false); }
            }} className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black disabled:opacity-40">{folderBusy ? "Saving…" : "Save account links"}</button>
          </div>
          {!selectedFolder ? <p className="mt-3 text-sm text-white/45">Choose an existing folder above to manage its account links.</p> : accounts.length === 0 ? <p className="mt-3 text-sm text-white/45">No connected Facebook, Instagram or YouTube accounts were found.</p> : <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {accounts.map((account) => <label key={account.id} className="flex items-center gap-3 rounded-lg border border-white/10 bg-black/20 p-3 text-sm">
              <input type="checkbox" checked={selectedAccountIds.includes(account.id)} onChange={(e) => setSelectedAccountIds((old) => e.target.checked ? [...old, account.id] : old.filter((id) => id !== account.id))} />
              <span className="min-w-0"><span className="block font-medium">{account.account_name}</span><span className="block text-xs capitalize text-white/45">{account.platform}</span></span>
            </label>)}
          </div>}
        </div>
        <div className="mt-6 border-t border-white/10 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{activeLibraryFolder ? libraryFolders.find((folder) => folder.key === activeLibraryFolder)?.name || "Folder contents" : `Folders (${libraryFolders.length})`}</h3><button type="button" onClick={() => void loadAssets().catch((e) => setError(e.message))} className="text-xs text-emerald-300">Refresh library</button></div>
          {!activeLibraryFolder ? (libraryFolders.length === 0 ? <p className="mt-3 text-sm text-white/50">No folders found yet. Upload a folder below.</p> : <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{libraryFolders.map((folder) => <button key={folder.key} type="button" onClick={() => { setActiveLibraryFolder(folder.key); setSelectedAssets([]); }} className="rounded-xl border border-white/10 bg-black/20 p-4 text-left transition hover:border-emerald-400/40 hover:bg-white/[0.04]"><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-400/10 text-xl">📁</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{folder.name}</span><span className="mt-1 block text-xs text-white/45">{folder.count} files · {folder.videos} videos · {folder.images} images</span></span><span className="text-white/35">›</span></div></button>)}</div>) : <><button type="button" onClick={() => { setActiveLibraryFolder(""); setSelectedAssets([]); }} className="mt-3 text-sm text-emerald-300">← Back to folders</button><div className="mt-3 grid gap-2 sm:grid-cols-2">{visibleAssets.map((asset) => <label key={`${asset.source}:${asset.id}`} className="flex min-w-0 items-center gap-3 rounded-xl border border-white/10 bg-black/20 p-3">{asset.source === "shared" ? <input type="checkbox" checked={selectedAssets.includes(asset.id)} onChange={(e) => setSelectedAssets((old) => e.target.checked ? [...old, asset.id] : old.filter((id) => id !== asset.id))} /> : <span className="w-4 shrink-0 text-center text-xs text-white/35">•</span>}{asset.previewUrl && asset.media_type === "image" ? <img src={asset.previewUrl} alt="" className="h-14 w-14 rounded-lg object-cover" /> : <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-white/10 text-xs uppercase">{asset.media_type}</div>}<span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{asset.title || asset.original_filename}</span><span className="block truncate text-xs text-white/45">{asset.original_filename} · {(asset.file_size_bytes / (1024 * 1024)).toFixed(1)} MB</span>{asset.source === "legacy" && <span className="block text-[11px] text-white/35">Original file · publishing history preserved · {asset.legacyStatus || "legacy"}</span>}</span></label>)}</div></>}
          <button type="button" onClick={organizeSelectedMedia} disabled={!selectedFolder || !selectedAssets.length || folderBusy} className="mt-4 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-black disabled:opacity-40">Organize selected new uploads ({selectedAssets.length})</button>
        </div>      </section>

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="text-lg font-medium">Upload a folder</h2>
        <p className="mt-1 text-sm text-white/55">New media is stored in the selected folder. It is not assigned to any social account.</p>
        <div className="mt-4 flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <p className="text-xs text-white/45">MP4, MOV, M4V, JPG, PNG, WEBP, GIF, HEIC or AVIF · Maximum 50 MB per file</p>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="rounded-xl border border-white/15 px-4 py-2.5 text-sm font-medium hover:bg-white/10 disabled:opacity-50">Choose folder</button>
          <input ref={inputRef} type="file" multiple accept={ALLOWED_EXTENSIONS.join(",")} onChange={selectFiles} className="hidden" {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} />
        </div>
        {items.length > 0 && <div className="mt-6 space-y-3">{items.map((item) => <div key={item.id} className="rounded-xl border border-white/10 bg-black/20 p-4"><div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center"><div className="min-w-0"><p className="truncate text-sm font-medium">{item.file.name}</p><p className="mt-1 text-xs text-white/45">{(item.file.size / (1024 * 1024)).toFixed(2)} MB · {item.message}</p></div><span className={`text-xs font-medium ${item.status === "complete" ? "text-emerald-400" : item.status === "failed" ? "text-red-400" : "text-white/55"}`}>{item.status === "complete" ? "Saved" : item.status === "uploading" ? `${item.progress}%` : item.status}</span></div>{item.status === "uploading" && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${item.progress}%` }} /></div>}</div>)}</div>}
        <div className="mt-6 flex flex-col items-start justify-between gap-3 border-t border-white/10 pt-5 sm:flex-row sm:items-center"><p className="text-xs text-white/45">{items.length} selected · {items.filter((i) => i.status === "ready" || i.status === "failed").length} ready to upload</p><button type="button" onClick={startUploads} disabled={busy || !items.some((i) => i.status === "ready" || i.status === "failed")} className="rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-black disabled:cursor-not-allowed disabled:opacity-40">{busy ? "Uploading…" : "Upload to shared library"}</button></div>
      </section>
      {error && <p role="alert" className="mt-4 rounded-lg border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="mt-4 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3 text-sm text-emerald-300">{notice}</p>}
    </main>
  );
}
