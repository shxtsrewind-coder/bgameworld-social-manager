"use client";

import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import * as tus from "tus-js-client";
import { createClient } from "@/lib/supabase/client";

type UploadItem = {
  id: string;
  file: File;
  progress: number;
  status: "ready" | "uploading" | "complete" | "failed";
  message: string;
};

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".mp4", ".mov", ".m4v", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".avif"];

export default function SharedMediaPage() {
  const supabase = createClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  function update(id: string, changes: Partial<UploadItem>) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item));
  }

  function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    setError("");
    setNotice("");

    const additions: UploadItem[] = files.map((file) => {
      const supported = ALLOWED_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));
      const tooLarge = file.size > MAX_FILE_SIZE;
      return {
        id: crypto.randomUUID(),
        file,
        progress: 0,
        status: "ready",
        message: !supported ? "Unsupported file type" : tooLarge ? "File exceeds the 50 MB limit" : "Ready to upload",
      };
    });

    setItems((current) => [...current, ...additions]);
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
    const initResponse = await fetch("/api/shared-media/upload/init", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: item.file.name, fileSize: item.file.size }),
    });
    const init = await initResponse.json();
    if (!initResponse.ok) throw new Error(init.error || "Could not prepare the upload.");

    const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!projectUrl || !publishableKey) throw new Error("Supabase upload configuration is missing.");
    const projectId = new URL(projectUrl).hostname.split(".")[0];

    await new Promise<void>((resolve, reject) => {
      const upload = new tus.Upload(item.file, {
        endpoint: `https://${projectId}.storage.supabase.co/storage/v1/upload/resumable`,
        retryDelays: [0, 3000, 5000, 10000, 20000],
        headers: { apikey: publishableKey },
        onBeforeRequest: async (request) => {
          request.setHeader("authorization", `Bearer ${await freshAccessToken()}`);
          request.setHeader("apikey", publishableKey);
        },
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        chunkSize: 6 * 1024 * 1024,
        metadata: {
          bucketName: init.bucket,
          objectName: init.storagePath,
          contentType: init.mimeType,
          cacheControl: "3600",
        },
        onError: reject,
        onProgress: (sent, total) => update(item.id, {
          status: "uploading",
          progress: Math.round(sent / total * 100),
          message: "Uploading original file…",
        }),
        onSuccess: () => resolve(),
      });

      upload.findPreviousUploads()
        .then((previous) => {
          if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
          upload.start();
        })
        .catch(reject);
    });

    const completeResponse = await fetch("/api/shared-media/upload/complete", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId: init.assetId, filename: item.file.name }),
    });
    const complete = await completeResponse.json();
    if (!completeResponse.ok) throw new Error(complete.error || "The file uploaded, but registration failed.");
  }

  async function startUploads() {
    if (busy) return;
    const ready = items.filter((item) => item.status === "ready" || item.status === "failed");
    const valid = ready.filter((item) =>
      item.file.size > 0 &&
      item.file.size <= MAX_FILE_SIZE &&
      ALLOWED_EXTENSIONS.some((ext) => item.file.name.toLowerCase().endsWith(ext))
    );
    if (!valid.length) {
      setError("Choose at least one supported file under 50 MB.");
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
    let completed = 0;
    let failed = 0;

    for (const item of valid) {
      update(item.id, { status: "uploading", progress: 0, message: "Preparing secure upload…" });
      try {
        await uploadOne(item);
        update(item.id, { status: "complete", progress: 100, message: "Saved to your shared library" });
        completed++;
      } catch (uploadError) {
        update(item.id, {
          status: "failed",
          message: uploadError instanceof Error ? uploadError.message : "Upload failed",
        });
        failed++;
      }
    }

    setNotice(`${completed} uploaded successfully${failed ? `; ${failed} need attention` : ""}.`);
    setBusy(false);
  }

  const readyCount = items.filter((item) => item.status === "ready" || item.status === "failed").length;

  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10 text-white">
      <div className="mb-8">
        <p className="text-sm font-medium uppercase tracking-[0.22em] text-emerald-400">Content workspace</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Shared media library</h1>
        <p className="mt-2 max-w-2xl text-sm text-white/60">
          Upload an original image or video once. You will be able to assign it to Facebook, Instagram and YouTube separately.
        </p>
      </div>

      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
        <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-lg font-medium">Add media</h2>
            <p className="mt-1 text-sm text-white/55">MP4, MOV, M4V, JPG, PNG, WEBP, GIF, HEIC or AVIF · Maximum 50 MB per file</p>
          </div>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}
            className="rounded-xl border border-white/15 px-4 py-2.5 text-sm font-medium hover:bg-white/10 disabled:opacity-50">
            Choose files
          </button>
          <input ref={inputRef} type="file" multiple accept={ALLOWED_EXTENSIONS.join(",")} onChange={selectFiles} className="hidden" />
        </div>

        {items.length > 0 && (
          <div className="mt-6 space-y-3">
            {items.map((item) => (
              <div key={item.id} className="rounded-xl border border-white/10 bg-black/20 p-4">
                <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.file.name}</p>
                    <p className="mt-1 text-xs text-white/45">{(item.file.size / (1024 * 1024)).toFixed(2)} MB · {item.message}</p>
                  </div>
                  <span className={`text-xs font-medium ${item.status === "complete" ? "text-emerald-400" : item.status === "failed" ? "text-red-400" : "text-white/55"}`}>
                    {item.status === "complete" ? "Saved" : item.status === "uploading" ? `${item.progress}%` : item.status}
                  </span>
                </div>
                {item.status === "uploading" && (
                  <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${item.progress}%` }} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
        {notice && <p role="status" className="mt-4 text-sm text-emerald-400">{notice}</p>}

        <div className="mt-6 flex flex-col items-start justify-between gap-3 border-t border-white/10 pt-5 sm:flex-row sm:items-center">
          <p className="text-xs text-white/45">{items.length} selected · {readyCount} ready to upload</p>
          <button type="button" onClick={startUploads} disabled={busy || readyCount === 0}
            className="rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? "Uploading…" : "Upload to shared library"}
          </button>
        </div>
      </section>

      <div className="mt-6 rounded-xl border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-amber-100/75">
        This is the first shared-library upload step. Platform selection and publishing are not enabled here yet. Your existing Facebook media library remains unchanged.
      </div>
    </main>
  );
}
