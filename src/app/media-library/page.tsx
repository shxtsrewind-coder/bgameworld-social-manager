
"use client";

import { useEffect, useRef, useState } from "react";
import type {
  ChangeEvent,
  InputHTMLAttributes,
} from "react";
import { createClient } from "@/lib/supabase/client";
import * as tus from "tus-js-client";

const BUCKET = "bgameworld-media";
const MAX_FILE_SIZE = 50 * 1024 * 1024;

type Category = {
  id: string;
  name: string;
};

type FacebookPageOption = {
  id: string;
  name: string;
  connected: boolean;
  socialAccountId: string | null;
};

type UploadStatus =
  | "ready"
  | "uploading"
  | "uploaded"
  | "skipped"
  | "failed";

type UploadItem = {
  id: string;
  file: File;
  category: string | null;
  status: UploadStatus;
  progress: number;
  message: string;
};

const allowedExtensions = [
  ".mp4",
  ".mov",
  ".m4v",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".heic",
  ".avif",
];

function getRelativePath(file: File): string {
  return (
    file as File & { webkitRelativePath?: string }
  ).webkitRelativePath || file.name;
}

function getCategoryName(file: File): string | null {
  const folders = getRelativePath(file)
    .split("/")
    .map((folder) => folder.trim())
    .filter(Boolean);

  // Preserve the existing Mr. Bean and Puzzle category assignments.
  const rootFolder = folders[0] || "";
  const normalizedRoot = rootFolder.toLowerCase();

  if (normalizedRoot === "mr. bean") {
    return "Mr Bean";
  }

  if (normalizedRoot === "mrbean-puzzle-pack") {
    return "Puzzle";
  }

  // Any other selected campaign folder becomes its own category.
  // This supports new Page folders without maintaining a hard-coded list.
  const categoryName = rootFolder
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return categoryName || null;
}

const contentTypesByExtension: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".avif": "image/avif",
};

function getFileExtension(file: File): string {
  const name = file.name.toLowerCase();
  return allowedExtensions.find((extension) =>
    name.endsWith(extension)
  ) || "";
}

function getMediaType(file: File): "image" | "video" {
  const contentType = contentTypesByExtension[getFileExtension(file)];
  return contentType.startsWith("image/") ? "image" : "video";
}

function getContentType(file: File): string {
  // Use the allowlisted extension, not the browser-provided MIME type.
  // File.type is client-controlled and can disagree with the filename.
  return contentTypesByExtension[getFileExtension(file)] ||
    "application/octet-stream";
}

function safePath(value: string): string {
  return value
    .replace(/[^\w.\-() ]/g, "_")
    .replace(/\s+/g, "_");
}

function getStoragePath(
  userId: string,
  socialAccountId: string,
  category: string,
  file: File
): string {
  const relativePath = getRelativePath(file);

  const safeRelativePath = relativePath
    .split("/")
    .slice(1)
    .map(safePath)
    .join("/");

  return `${userId}/${socialAccountId}/${safePath(category)}/${safeRelativePath}`;
}

export default function MediaLibraryPage() {
  const supabase = createClient();
  const inputRef = useRef<HTMLInputElement>(null);

  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [facebookPages, setFacebookPages] = useState<FacebookPageOption[]>([]);
  const [selectedSocialAccountId, setSelectedSocialAccountId] = useState("");
  const [pagesLoading, setPagesLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [cleanupRunning, setCleanupRunning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState("");
  const [cleanupError, setCleanupError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadFacebookPages() {
      setPagesLoading(true);
      try {
        const response = await fetch("/api/auth/facebook", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not load Facebook Pages.");
        const connectedPages = (Array.isArray(result.pages) ? result.pages : [])
          .filter((page: FacebookPageOption) => page.connected && page.socialAccountId);
        if (!active) return;
        setFacebookPages(connectedPages);
        setSelectedSocialAccountId((current) =>
          current && connectedPages.some((page: FacebookPageOption) => page.socialAccountId === current)
            ? current
            : connectedPages.find((page: FacebookPageOption) => page.id === "1486405157887685")?.socialAccountId
              ?? connectedPages[0]?.socialAccountId
              ?? ""
        );
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : "Could not load Facebook Pages.");
      } finally {
        if (active) setPagesLoading(false);
      }
    }

    void loadFacebookPages();
    return () => { active = false; };
  }, []);

  async function deleteStanfordTestVideos() {
    const confirmed = window.confirm(
      "Permanently delete the 15 uploaded Stanford Prison 2 test videos from Beta Homes and delete the Stanford Prison 2 category if empty? Other Page media and queued content will not be targeted. This cannot be undone."
    );
    if (!confirmed) return;

    setCleanupRunning(true);
    setCleanupError("");
    setCleanupResult("");
    try {
      const response = await fetch("/api/media-library/delete-stanford-test-videos", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || "The test videos could not be deleted.");
      }
      setCleanupResult(result.categoryDeleted ? `Deleted ${result.deleted} test videos and removed the empty Stanford Prison 2 category.` : result.warning || `Deleted ${result.deleted} test videos. The category was not removed because it may still contain content.`);
    } catch (cleanupError) {
      setCleanupError(cleanupError instanceof Error ? cleanupError.message : "Cleanup failed.");
    } finally {
      setCleanupRunning(false);
    }
  }

  function updateItem(
    id: string,
    changes: Partial<UploadItem>
  ) {
    setQueue((current) =>
      current.map((item) =>
        item.id === id ? { ...item, ...changes } : item
      )
    );
  }

  function selectFolder(event: ChangeEvent<HTMLInputElement>) {
    setError("");
    setMessage("");

    const files = Array.from(event.target.files || []);

    event.target.value = "";

    const supportedFiles = files.filter((file) =>
      allowedExtensions.some((extension) =>
        file.name.toLowerCase().endsWith(extension)
      )
    );

    const newItems: UploadItem[] = supportedFiles.map((file) => {
      const category = getCategoryName(file);
      const relativePath = getRelativePath(file);
      const oversized = file.size > MAX_FILE_SIZE;

      return {
        id: `${relativePath}-${file.size}-${file.lastModified}`,
        file,
        category,
        status:
          !category || oversized ? "skipped" : "ready",
        progress: 0,
        message: oversized
          ? "Skipped: exceeds Supabase 50 MB limit"
          : category
            ? "Ready to upload"
            : `Not in a recognised folder. Path: ${relativePath}`,
      };
    });

    setQueue((current) => {
      const existingIds = new Set(
        current.map((item) => item.id)
      );

      const additions = newItems.filter(
        (item) => !existingIds.has(item.id)
      );

      const combined = [...current, ...additions];

      const recognised = combined.filter(
        (item) =>
          item.category !== null &&
          item.file.size <= MAX_FILE_SIZE
      ).length;

      const skipped = combined.filter(
        (item) => item.status === "skipped"
      ).length;

      setMessage(
        `${additions.length} new files added. ${recognised} ready to upload and ${skipped} skipped in total.`
      );

      return combined;
    });
  }

  // Get a fresh Supabase access token when necessary.
  async function getFreshAccessToken(): Promise<string> {
    const {
      data: { session },
      error,
    } = await supabase.auth.getSession();

    if (error || !session) {
      throw new Error(
        "Your session has expired. Please sign in again."
      );
    }

    // Refresh when the token has less than two minutes remaining.
    if (
      session.expires_at &&
      session.expires_at * 1000 <= Date.now() + 120_000
    ) {
      const {
        data: { session: refreshedSession },
        error: refreshError,
      } = await supabase.auth.refreshSession();

      if (refreshError || !refreshedSession) {
        throw new Error(
          "Could not refresh your login. Please sign in again."
        );
      }

      return refreshedSession.access_token;
    }

    return session.access_token;
  }

  async function uploadFile(
    item: UploadItem,
    userId: string,
    projectId: string,
    publishableKey: string,
    categoryId: string,
    socialAccountId: string
  ) {
    const mediaType = getMediaType(item.file);
    const contentType = getContentType(item.file);

    const storagePath = getStoragePath(
      userId,
      socialAccountId,
      item.category!,
      item.file
    );

    const pathParts = storagePath.split("/");
    const fileName = pathParts.pop()!;
    const folderPath = pathParts.join("/");

    // Check Storage first to prevent re-uploading existing files.
    const {
      data: existingObjects,
      error: listError,
    } = await supabase.storage
      .from(BUCKET)
      .list(folderPath, {
        search: fileName,
        limit: 100,
      });

    if (listError) {
      throw new Error(
        `Could not check existing Storage file: ${listError.message}`
      );
    }

    const alreadyInStorage = (existingObjects || []).some(
      (object) => object.name === fileName
    );

    if (!alreadyInStorage) {
      await new Promise<void>((resolve, reject) => {
        const upload = new tus.Upload(item.file, {
          endpoint: `https://${projectId}.storage.supabase.co/storage/v1/upload/resumable`,

          retryDelays: [0, 3000, 5000, 10000, 20000],

          headers: {
            apikey: publishableKey,
          },

          // Obtain a current access token before every TUS request.
          onBeforeRequest: async (request) => {
            const freshToken = await getFreshAccessToken();

            request.setHeader(
              "authorization",
              `Bearer ${freshToken}`
            );

            request.setHeader("apikey", publishableKey);
          },

          uploadDataDuringCreation: true,
          removeFingerprintOnSuccess: true,
          chunkSize: 6 * 1024 * 1024,

          metadata: {
            bucketName: BUCKET,
            objectName: storagePath,
            contentType,
            cacheControl: "3600",
          },

          onError(uploadError) {
            reject(uploadError);
          },

          onProgress(bytesUploaded, bytesTotal) {
            updateItem(item.id, {
              progress: Math.round(
                (bytesUploaded / bytesTotal) * 100
              ),
              status: "uploading",
              message: "Uploading...",
            });
          },

          onSuccess() {
            resolve();
          },
        });

        upload
          .findPreviousUploads()
          .then((previousUploads) => {
            if (previousUploads.length > 0) {
              upload.resumeFromPreviousUpload(
                previousUploads[0]
              );
            }

            upload.start();
          })
          .catch(reject);
      });
    }

    // Check whether the database record already exists.
    // This prevents duplicate records after an interrupted upload.
    const {
      data: existingRecords,
      error: recordCheckError,
    } = await supabase
      .from("content")
      .select("id")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .eq("category_id", categoryId)
      .eq("media_path", storagePath)
      .limit(1);

    if (recordCheckError) {
      throw new Error(
        `File is in Storage, but its database record could not be checked: ${recordCheckError.message}`
      );
    }

    if (existingRecords && existingRecords.length > 0) {
      return;
    }

    // Create the database record only if it doesn't exist.
    const title = item.file.name.replace(/\.[^/.]+$/, "");

    const { error: insertError } = await supabase
      .from("content")
      .insert({
        user_id: userId,
        social_account_id: socialAccountId,
        category_id: categoryId,
        title,
        source_filename: item.file.name,
        media_path: storagePath,
        media_type: mediaType,
        status: "draft",
      });

    if (insertError) {
      // Another upload may have created this record after our initial
      // lookup. Treat that unique-index conflict as a successful recovery.
      if (insertError.code === "23505") {
        const { data: concurrentRecord, error: concurrentCheckError } =
          await supabase
            .from("content")
            .select("id")
            .eq("user_id", userId)
            .eq("social_account_id", socialAccountId)
            .eq("media_path", storagePath)
            .limit(1)
            .maybeSingle();

        if (!concurrentCheckError && concurrentRecord) {
          return;
        }

        if (concurrentCheckError) {
          throw new Error(
            `Duplicate upload was detected, but the existing record could not be verified: ${concurrentCheckError.message}`
          );
        }
      }

      throw new Error(
        `File is in Storage, but database record failed: ${insertError.message}`
      );
    }
  }

  async function startUploads() {
    if (uploading) return;

    if (!selectedSocialAccountId) {
      setError("Connect a Facebook Page before uploading media.");
      return;
    }

    setError("");
    setMessage("");

    const readyItems = queue.filter(
      (item) =>
        item.category &&
        item.file.size <= MAX_FILE_SIZE &&
        (item.status === "ready" ||
          item.status === "failed")
    );

    if (readyItems.length === 0) {
      setError("There are no files ready to upload.");
      return;
    }

    setUploading(true);

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        throw new Error(
          "Please sign in again before uploading."
        );
      }

      // Make sure the session can be refreshed before starting.
      await getFreshAccessToken();

      const { data: categories, error: categoryError } =
        await supabase
          .from("content_categories")
          .select("id,name");

      if (categoryError) {
        throw new Error(categoryError.message);
      }

      const categoryMap = new Map<string, string>();

      (categories as Category[]).forEach((category) => {
        categoryMap.set(
          category.name.toLowerCase(),
          category.id
        );
      });

      // Create a user-owned category for each new campaign folder.
      // Existing shared Mr. Bean and Puzzle categories remain unchanged.
      const requestedCategories = Array.from(
        new Set(
          readyItems
            .map((item) => item.category)
            .filter((name): name is string => Boolean(name))
        )
      );

      for (const categoryName of requestedCategories) {
        if (categoryMap.has(categoryName.toLowerCase())) continue;

        const { data: createdCategory, error: createCategoryError } =
          await supabase
            .from("content_categories")
            .insert({
              user_id: user.id,
              name: categoryName,
              description: "Automatically created from an uploaded campaign folder.",
            })
            .select("id")
            .single();

        if (createCategoryError || !createdCategory) {
          throw new Error(
            `Could not create campaign category "${categoryName}": ${createCategoryError?.message || "No category ID returned"}`
          );
        }

        categoryMap.set(categoryName.toLowerCase(), createdCategory.id);
      }

      const projectUrl =
        process.env.NEXT_PUBLIC_SUPABASE_URL!;

      const projectId = new URL(projectUrl).hostname.split(".")[0];

      const publishableKey =
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

      let completed = 0;
      let failed = 0;
      let skipped = 0;

      for (const item of readyItems) {
        const categoryId =
          categoryMap.get(item.category!.toLowerCase()) ||
          (item.category === "Puzzle"
            ? categoryMap.get("puzzles")
            : undefined);

        if (!categoryId) {
          updateItem(item.id, {
            status: "skipped",
            message: `Category "${item.category}" not found in Supabase`,
          });

          skipped++;
          continue;
        }

        updateItem(item.id, {
          status: "uploading",
          progress: 0,
          message: "Checking existing files...",
        });

        try {
          await uploadFile(
            item,
            user.id,
            projectId,
            publishableKey,
            categoryId,
            selectedSocialAccountId
          );

          updateItem(item.id, {
            status: "uploaded",
            progress: 100,
            message: "Uploaded and saved successfully",
          });

          completed++;
        } catch (uploadError) {
          updateItem(item.id, {
            status: "failed",
            message:
              uploadError instanceof Error
                ? uploadError.message
                : "Upload failed",
          });

          failed++;
        }
      }

      setMessage(
        `Finished. Uploaded or recovered: ${completed}. Skipped: ${skipped}. Failed: ${failed}.`
      );
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "Something went wrong."
      );
    } finally {
      setUploading(false);
    }
  }

  const readyCount = queue.filter(
    (item) =>
      item.category !== null &&
      item.file.size <= MAX_FILE_SIZE &&
      (item.status === "ready" ||
        item.status === "failed")
  ).length;

  const uploadedCount = queue.filter(
    (item) => item.status === "uploaded"
  ).length;

  const skippedCount = queue.filter(
    (item) => item.status === "skipped"
  ).length;

  const failedCount = queue.filter(
    (item) => item.status === "failed"
  ).length;

  const oversizedCount = queue.filter(
    (item) => item.file.size > MAX_FILE_SIZE
  ).length;

  const mrBeanCount = queue.filter(
    (item) =>
      item.category === "Mr Bean" &&
      item.file.size <= MAX_FILE_SIZE
  ).length;

  const puzzleVideoCount = queue.filter(
    (item) =>
      item.category === "Puzzle" &&
      getMediaType(item.file) === "video" &&
      item.file.size <= MAX_FILE_SIZE
  ).length;

  const puzzlePictureCount = queue.filter(
    (item) =>
      item.category === "Puzzle" &&
      getMediaType(item.file) === "image" &&
      item.file.size <= MAX_FILE_SIZE
  ).length;

  return (
    <main className="min-h-screen bg-[#080b14] p-6 text-white md:p-10">
      <div className="mx-auto max-w-6xl">
        <div className="mb-8">
          <p className="mb-2 text-sm font-semibold uppercase tracking-[0.2em] text-emerald-400">
            BGameWorld Social Manager
          </p>

          <h1 className="text-3xl font-bold">
            Media Library
          </h1>

          <p className="mt-2 text-sm text-slate-400">
            Upload media into the selected Facebook Page’s separate content library.
          </p>
        </div>

        <section className="mb-6 rounded-2xl border border-slate-800 bg-[#111827] p-6">
          <label htmlFor="upload-facebook-page" className="mb-2 block text-sm font-semibold text-slate-200">
            Upload to Facebook Page
          </label>
          <select
            id="upload-facebook-page"
            value={selectedSocialAccountId}
            onChange={(event) => setSelectedSocialAccountId(event.target.value)}
            disabled={pagesLoading || uploading || queue.length > 0}
            className="w-full max-w-xl rounded-xl border border-slate-700 bg-[#0b1220] px-4 py-3 text-sm text-white disabled:opacity-60"
          >
            <option value="">Select a connected Page</option>
            {facebookPages.map((page) => (
              <option key={page.socialAccountId} value={page.socialAccountId!}>{page.name}</option>
            ))}
          </select>
          <p className="mt-2 text-xs text-slate-500">
            {pagesLoading ? "Loading connected Pages…" : queue.length > 0 ? "Clear the upload queue before changing Pages." : "Uploads and media records will belong only to this Page."}
          </p>
          {!pagesLoading && facebookPages.length === 0 && (
            <p className="mt-3 text-sm text-amber-300">No connected Facebook Pages were found. Connect a Page first.</p>
          )}
        </section>

        {selectedSocialAccountId === "4973fa53-a389-4e22-a95b-8450473f113a" && (
          <section className="mb-6 rounded-2xl border border-amber-700/50 bg-amber-950/20 p-6">
            <h2 className="text-base font-semibold text-amber-200">Test media cleanup</h2>
            <p className="mt-2 text-sm leading-6 text-slate-300">
              This removes only the 15 Stanford Prison 2 test videos (Short01.mp4–Short15.mp4) uploaded to Beta Homes. The Stanford Prison 2 campaign category will also be deleted once it is empty. Other Page media and queued content are not targeted.
            </p>
            <button
              type="button"
              onClick={deleteStanfordTestVideos}
              disabled={cleanupRunning || uploading}
              className="mt-4 rounded-xl border border-red-500/60 bg-red-500/10 px-5 py-3 text-sm font-semibold text-red-200 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {cleanupRunning ? "Checking and deleting test videos…" : "Delete the 15 test videos"}
            </button>
            {cleanupResult && <p className="mt-3 text-sm text-emerald-300">{cleanupResult}</p>}
            {cleanupError && <p className="mt-3 text-sm text-red-300">{cleanupError}</p>}
          </section>
        )}

        <section className="rounded-2xl border border-slate-800 bg-[#111827] p-6">
          <h2 className="text-lg font-semibold">
            Select your campaign folders
          </h2>

          <p className="mt-2 text-sm leading-6 text-slate-400">
            Select any campaign folder, one at a time. Its folder name will be
            recognised automatically and used as its category. New campaign
            folders do not need to be added to a preset list.
          </p>

          <div className="mt-4 space-y-2 text-sm text-slate-300">
            <p>• Existing folders such as MR. BEAN and MrBean-Puzzle-Pack continue to work.</p>
            <p>• New folders such as BETA HOMES or Stanford_Prison 2 are recognised automatically.</p>
            <p>• Uploads are saved only to the Facebook Page selected above.</p>
          </div>

          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={selectFolder}
            {...({
              webkitdirectory: "",
              directory: "",
            } as InputHTMLAttributes<HTMLInputElement> & {
              webkitdirectory?: string;
              directory?: string;
            })}
          />

          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="mt-6 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-black transition hover:bg-emerald-400 disabled:opacity-50"
          >
            Add folder to upload queue
          </button>
        </section>

        {queue.length > 0 && (
          <>
            <section className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-[#111827] p-4">
                <p className="text-xs text-slate-400">Ready to upload</p>
                <p className="mt-2 text-2xl font-bold">
                  {readyCount}
                </p>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#111827] p-4">
                <p className="text-xs text-slate-400">Uploaded</p>
                <p className="mt-2 text-2xl font-bold text-emerald-400">
                  {uploadedCount}
                </p>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#111827] p-4">
                <p className="text-xs text-slate-400">Skipped</p>
                <p className="mt-2 text-2xl font-bold text-yellow-400">
                  {skippedCount}
                </p>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#111827] p-4">
                <p className="text-xs text-slate-400">Failed</p>
                <p className="mt-2 text-2xl font-bold text-red-400">
                  {failedCount}
                </p>
              </div>
            </section>

            <section className="mt-4 rounded-2xl border border-slate-800 bg-[#111827] p-5">
              <h2 className="mb-3 text-sm font-semibold text-slate-300">
                Folder breakdown
              </h2>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from(new Set(queue.map((item) => item.category).filter((name): name is string => Boolean(name)))).map((categoryName) => (
                  <p key={categoryName} className="text-sm text-slate-400">
                    {categoryName}:{" "}
                    <strong className="text-white">
                      {queue.filter((item) => item.category === categoryName && item.file.size <= MAX_FILE_SIZE).length}
                    </strong>
                  </p>
                ))}
              </div>

              <p className="mt-3 text-xs text-yellow-400">
                Oversized files skipped: {oversizedCount}
              </p>
            </section>

            <section className="mt-6 rounded-2xl border border-slate-800 bg-[#111827] p-6">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-lg font-semibold">
                    Upload queue
                  </h2>

                  <p className="mt-1 text-sm text-slate-400">
                    {queue.length} supported files selected
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => { setQueue([]); setMessage(""); setError(""); }}
                    disabled={uploading}
                    className="rounded-xl border border-slate-700 px-4 py-3 text-sm font-semibold text-slate-300 hover:border-slate-500 disabled:opacity-50"
                  >
                    Clear queue
                  </button>
                  <button
                    type="button"
                    onClick={startUploads}
                    disabled={uploading || readyCount === 0 || !selectedSocialAccountId}
                  className="rounded-xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                    {uploading ? "Uploading..." : "Start uploads"}
                  </button>
                </div>
              </div>

              {message && (
                <p className="mt-4 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-300">
                  {message}
                </p>
              )}

              {error && (
                <p className="mt-4 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">
                  {error}
                </p>
              )}

              <div className="mt-6 max-h-[550px] space-y-3 overflow-y-auto">
                {queue.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-800 bg-[#0b1220] p-4"
                  >
                    <div className="flex flex-col justify-between gap-2 sm:flex-row">
                      <div className="min-w-0">
                        <p className="break-all text-sm font-medium">
                          {item.file.name}
                        </p>

                        <p className="mt-1 text-xs text-slate-400">
                          {item.category || "Uncategorised"}
                          {" · "}
                          {getMediaType(item.file)}
                          {" · "}
                          {(item.file.size / (1024 * 1024)).toFixed(2)} MB
                        </p>
                      </div>

                      <span
                        className={`text-xs font-semibold ${
                          item.status === "uploaded"
                            ? "text-emerald-400"
                            : item.status === "failed"
                              ? "text-red-400"
                              : item.status === "skipped"
                                ? "text-yellow-400"
                                : item.status === "uploading"
                                  ? "text-blue-400"
                                  : "text-slate-400"
                        }`}
                      >
                        {item.status.toUpperCase()}
                      </span>
                    </div>

                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{
                          width: `${item.progress}%`,
                        }}
                      />
                    </div>

                    <p className="mt-2 break-words text-xs text-slate-500">
                      {item.message}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </main>
  );
}