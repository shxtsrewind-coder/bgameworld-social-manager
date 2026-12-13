"use client";

import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import * as tus from "tus-js-client";
import { createClient } from "@/lib/supabase/client";

export type UploaderFolder = { id: string; name: string; parent_id?: string | null };
type UploadItem = { id: string; file: File; folderId: string | null; progress: number; status: "ready" | "uploading" | "complete" | "failed" | "skipped"; message: string };

export const MAX_FILE_SIZE = 50 * 1024 * 1024;
export const ALLOWED_EXTENSIONS = [".mp4", ".mov", ".m4v", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".avif"];

const directoryPicker = { webkitdirectory: "", directory: "" } as Record<string, string>;

/**
 * Uploads a whole folder from the user's computer (creating or reusing a
 * library folder with the same name), or adds files to an existing folder.
 * Uploads start as soon as files are chosen.
 */
export function FolderUploader({
  folders,
  targetFolder,
  onFolderReady,
  onUploaded,
}: {
  folders: UploaderFolder[];
  targetFolder?: { id: string; name: string } | null;
  onFolderReady?: (folder: { id: string; name: string }) => void | Promise<void>;
  onUploaded?: (result: { folderId: string | null; completed: number; failed: number }) => void | Promise<void>;
}) {
  const supabase = createClient();
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  function update(id: string, changes: Partial<UploadItem>) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item));
  }

  async function prepareFolder(folderName: string) {
    const existing = folders.find((folder) => folder.name.toLowerCase() === folderName.toLowerCase() && !folder.parent_id);
    if (existing) return { id: existing.id, name: existing.name };
    const response = await fetch("/api/media-folders", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: folderName }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not create the uploaded folder.");
    return { id: result.folder.id as string, name: result.folder.name as string };
  }

  async function chooseFiles(event: ChangeEvent<HTMLInputElement>, mode: "folder" | "files") {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    setError(""); setNotice("");
    if (!files.length || busy) return;

    let folder: { id: string; name: string } | null = null;
    try {
      if (mode === "files") folder = targetFolder ?? null;
      else {
        const relative = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || "";
        const folderName = relative.split("/")[0]?.trim().slice(0, 120);
        if (folderName) folder = await prepareFolder(folderName);
      }
      if (folder) await onFolderReady?.(folder);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not prepare the folder upload.");
      return;
    }

    const additions: UploadItem[] = files.map((file) => {
      const supported = ALLOWED_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));
      const tooLarge = file.size > MAX_FILE_SIZE;
      const ok = supported && !tooLarge && file.size > 0;
      return { id: crypto.randomUUID(), file, folderId: folder?.id ?? null, progress: 0, status: ok ? "ready" : "skipped", message: !supported ? "Skipped: unsupported file type" : tooLarge ? "Skipped: larger than 50 MB" : file.size === 0 ? "Skipped: empty file" : "Waiting to upload" };
    });
    setItems(additions);
    await uploadAll(additions, folder);
  }

  async function freshAccessToken() {
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session) throw new Error("Your session has expired. Please sign in again.");
    if (session.expires_at && session.expires_at * 1000 < Date.now() + 120_000) {
      const { data: { session: refreshed }, error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError || !refreshed) throw new Error("Could not refresh your login. Please sign in again.");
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
        onProgress: (sent, total) => update(item.id, { status: "uploading", progress: Math.round(sent / total * 100), message: "Uploading…" }),
        onSuccess: () => resolve(),
      });
      upload.findPreviousUploads().then((previous) => { if (previous.length) upload.resumeFromPreviousUpload(previous[0]); upload.start(); }).catch(reject);
    });
    const completeResponse = await fetch("/api/shared-media/upload/complete", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assetId: init.assetId, filename: item.file.name, folderId: item.folderId }) });
    const complete = await completeResponse.json();
    if (!completeResponse.ok) throw new Error(complete.error || "Uploaded, but library registration failed.");
  }

  async function uploadAll(list: UploadItem[], folder: { id: string; name: string } | null) {
    const ready = list.filter((item) => item.status === "ready" || item.status === "failed");
    if (!ready.length) { setError("None of those files can be uploaded. Use MP4, MOV, M4V, JPG, PNG, WEBP, GIF, HEIC or AVIF under 50 MB."); return; }
    setBusy(true); setError("");
    let completed = 0, failed = 0;
    for (const item of ready) {
      update(item.id, { status: "uploading", progress: 0, message: "Preparing secure upload…" });
      try { await uploadOne(item); update(item.id, { status: "complete", progress: 100, message: "Saved" }); completed++; }
      catch (e) { update(item.id, { status: "failed", message: e instanceof Error ? e.message : "Upload failed" }); failed++; }
    }
    const skipped = list.length - ready.length;
    setNotice(`${completed} file(s) uploaded${folder ? ` to ${folder.name}` : ""}${failed ? `; ${failed} failed (use Retry)` : ""}${skipped ? `; ${skipped} skipped` : ""}.`);
    setBusy(false);
    await onUploaded?.({ folderId: folder?.id ?? null, completed, failed });
  }

  const failedItems = items.filter((item) => item.status === "failed");
  const done = items.filter((item) => item.status === "complete").length;
  const toUpload = items.filter((item) => item.status !== "skipped").length;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => folderInput.current?.click()} disabled={busy} className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-black hover:bg-emerald-400 disabled:opacity-50">Upload a folder</button>
        {targetFolder && <button type="button" onClick={() => fileInput.current?.click()} disabled={busy} className="rounded-xl border border-white/15 px-4 py-2.5 text-sm font-medium hover:bg-white/10 disabled:opacity-50">Add files to {targetFolder.name}</button>}
        <span className="text-xs text-white/45">Videos or images · up to 50 MB each</span>
        <input ref={folderInput} type="file" multiple accept={ALLOWED_EXTENSIONS.join(",")} onChange={(event) => void chooseFiles(event, "folder")} className="hidden" {...directoryPicker} />
        <input ref={fileInput} type="file" multiple accept={ALLOWED_EXTENSIONS.join(",")} onChange={(event) => void chooseFiles(event, "files")} className="hidden" />
      </div>
      {items.length > 0 && <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{busy ? `Uploading ${done + 1} of ${toUpload}…` : `${done} of ${toUpload} uploaded`}</span>
          {!busy && failedItems.length > 0 && <button type="button" onClick={() => void uploadAll(failedItems, null)} className="text-xs font-semibold text-emerald-300">Retry {failedItems.length} failed</button>}
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${toUpload ? Math.round(done / toUpload * 100) : 0}%` }} /></div>
        <ul className="mt-3 max-h-56 space-y-1 overflow-y-auto text-xs">
          {items.map((item) => <li key={item.id} className="flex justify-between gap-3"><span className="truncate text-white/70">{item.file.name}</span><span className={item.status === "complete" ? "text-emerald-400" : item.status === "failed" ? "text-red-400" : item.status === "skipped" ? "text-amber-300" : "text-white/45"}>{item.status === "uploading" ? `${item.progress}%` : item.message}</span></li>)}
        </ul>
      </div>}
      {error && <p role="alert" className="mt-3 rounded-lg border border-red-400/20 bg-red-400/5 p-3 text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3 text-sm text-emerald-300">{notice}</p>}
    </div>
  );
}
