"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FolderUploader } from "@/components/folder-uploader";

type Folder = { id: string; parent_id: string | null; name: string; uploadable?: boolean };
type Asset = { id: string; original_filename: string; title: string | null; media_type: string; mime_type: string; file_size_bytes: number; folder_id: string | null; folderName?: string | null; previewUrl: string | null; source: "shared" | "legacy"; legacyStatus?: string };
type LibraryFolder = { key: string; name: string; count: number; videos: number; images: number };

export default function SharedMediaPage() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selectedAssets, setSelectedAssets] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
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

  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10 text-white">
      <div className="mb-8">
        <p className="text-sm font-medium uppercase tracking-[0.22em] text-emerald-400">Content workspace</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Shared media library</h1>
        <p className="mt-2 max-w-2xl text-sm text-white/60">Upload and store your content in folders. This library is independent of your social accounts.</p>
      </div>

      <section className="mb-6 rounded-2xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="text-lg font-medium">Your saved folders</h2>
        <p className="mt-1 text-sm text-white/55">Browse your folders and organize uploads. Auto-posting is set up on the Auto-Pilot page.</p>

        <div className="mt-4">
          <label className="text-sm text-white/70">Selected folder</label>
          <select value={selectedFolder} onChange={(e) => { const id=e.target.value; setSelectedFolder(id); setSelectedAssets([]); }} className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-sm text-white">
            <option value="">Choose a folder</option>{folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4">
          <p className="text-sm text-white/70">Want a folder to post itself? Choose its accounts and posts per day on the Auto-Pilot page.</p>
          <Link href="/auto-pilot" className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black hover:bg-emerald-400">Set up auto-posting</Link>
        </div>
        <div className="mt-6 border-t border-white/10 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{activeLibraryFolder ? libraryFolders.find((folder) => folder.key === activeLibraryFolder)?.name || "Folder contents" : `Folders (${libraryFolders.length})`}</h3><button type="button" onClick={() => void loadAssets().catch((e) => setError(e.message))} className="text-xs text-emerald-300">Refresh library</button></div>
          {!activeLibraryFolder ? (libraryFolders.length === 0 ? <p className="mt-3 text-sm text-white/50">No folders found yet. Upload a folder below.</p> : <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{libraryFolders.map((folder) => <button key={folder.key} type="button" onClick={() => { setActiveLibraryFolder(folder.key); setSelectedAssets([]); }} className="rounded-xl border border-white/10 bg-black/20 p-4 text-left transition hover:border-emerald-400/40 hover:bg-white/[0.04]"><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-400/10 text-xl">📁</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{folder.name}</span><span className="mt-1 block text-xs text-white/45">{folder.count} files · {folder.videos} videos · {folder.images} images</span></span><span className="text-white/35">›</span></div></button>)}</div>) : <><button type="button" onClick={() => { setActiveLibraryFolder(""); setSelectedAssets([]); }} className="mt-3 text-sm text-emerald-300">← Back to folders</button><div className="mt-3 grid gap-2 sm:grid-cols-2">{visibleAssets.map((asset) => <label key={`${asset.source}:${asset.id}`} className="flex min-w-0 items-center gap-3 rounded-xl border border-white/10 bg-black/20 p-3">{asset.source === "shared" ? <input type="checkbox" checked={selectedAssets.includes(asset.id)} onChange={(e) => setSelectedAssets((old) => e.target.checked ? [...old, asset.id] : old.filter((id) => id !== asset.id))} /> : <span className="w-4 shrink-0 text-center text-xs text-white/35">•</span>}{asset.previewUrl && asset.media_type === "image" ? <img src={asset.previewUrl} alt="" className="h-14 w-14 rounded-lg object-cover" /> : <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-white/10 text-xs uppercase">{asset.media_type}</div>}<span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{asset.title || asset.original_filename}</span><span className="block truncate text-xs text-white/45">{asset.original_filename} · {(asset.file_size_bytes / (1024 * 1024)).toFixed(1)} MB</span>{asset.source === "legacy" && <span className="block text-[11px] text-white/35">Original file · publishing history preserved · {asset.legacyStatus || "legacy"}</span>}</span></label>)}</div></>}
          <button type="button" onClick={organizeSelectedMedia} disabled={!selectedFolder || !selectedAssets.length || folderBusy} className="mt-4 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-black disabled:opacity-40">Organize selected new uploads ({selectedAssets.length})</button>
        </div>      </section>

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="text-lg font-medium">Upload a folder</h2>
        <p className="mt-1 text-sm text-white/55">Choose a folder on your computer. Its files go into a library folder with the same name (created if needed).</p>
        <div className="mt-4">
          <FolderUploader
            folders={folders.filter((folder) => folder.uploadable)}
            targetFolder={(() => { const folder = folders.find((item) => item.id === selectedFolder && item.uploadable); return folder ? { id: folder.id, name: folder.name } : null; })()}
            onFolderReady={async (folder) => { await loadFolders(); setSelectedFolder(folder.id); }}
            onUploaded={async () => { await loadAssets().catch(() => undefined); }}
          />
        </div>
      </section>
      {error && <p role="alert" className="mt-4 rounded-lg border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="mt-4 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3 text-sm text-emerald-300">{notice}</p>}
    </main>
  );
}
