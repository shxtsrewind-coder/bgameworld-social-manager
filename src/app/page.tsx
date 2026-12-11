
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import LogoutButton from "@/components/logout-button";
import Link from "next/link";

type Category = {
  id: string;
  name: string;
};

type ContentRow = {
  id: string;
  title: string;
  category_id: string | null;
  status: string;
  media_type: string;
  created_at: string;
  media_path: string | null;
  caption: string | null;
};

type MediaAsset = {
  id: string;
  title: string;
  media_path: string;
  source_filename: string;
  media_type: string;
};

type Post = {
  id: string;
  title: string;
  category: string;
  status: string;
  date: string;
  mediaType: string;
  mediaPath: string | null;
  caption: string | null;
};

type QueueEntry = {
  id: string;
  contentId: string;
  title: string;
  mediaType: string;
  scheduledAt: string;
  status: string;
  attempts: number;
  createdAt: string;
};

type PublishingHistoryRow = {
  id: string;
  content_id: string | null;
  platform: string;
  status: string;
  published_at: string | null;
  created_at: string;
};

type CategorySetting = {
  postsPerDay: number;
  enabled: boolean;
};

type FacebookPageOption = {
  id: string;
  name: string;
  tasks: string[];
  connected: boolean;
  socialAccountId: string | null;
};

const navigation = [
  { name: "Overview", icon: "◫" },
  { name: "Content library", icon: "▤" },
  { name: "Upload media", icon: "⬆" },
  { name: "Publishing queue", icon: "◷" },
  { name: "Auto-Pilot", icon: "✦" },
  { name: "Calendar", icon: "▦" },
  { name: "Social accounts", icon: "◎" },
  { name: "Publishing history", icon: "↗" },
];

export default function Dashboard() {
  const [activePage, setActivePage] = useState("Overview");
  const [applicationRole, setApplicationRole] = useState<"owner" | "admin" | "editor" | null>(null);
  const isAdmin = applicationRole === "owner" || applicationRole === "admin";
  const visibleNavigation = navigation.filter((item) =>
    isAdmin || (item.name !== "Auto-Pilot" && item.name !== "Social accounts")
  );

  const [posts, setPosts] = useState<Post[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [publishingHistory, setPublishingHistory] = useState<PublishingHistoryRow[]>([]);
  const [queueEntries, setQueueEntries] = useState<QueueEntry[]>([]);
  const [queueActionId, setQueueActionId] = useState("");

  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [selectedMediaId, setSelectedMediaId] = useState("");
  const [caption, setCaption] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [generatingCaption, setGeneratingCaption] = useState(false);
  const [publishingId, setPublishingId] = useState("");
  const [deletingId, setDeletingId] = useState("");

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [facebookConnected, setFacebookConnected] = useState(false);
  const [facebookPageName, setFacebookPageName] = useState("");
  const [facebookLoading, setFacebookLoading] = useState(true);
  const [facebookError, setFacebookError] = useState("");
  const [facebookPages, setFacebookPages] = useState<FacebookPageOption[]>([]);
  const [facebookPagesLoading, setFacebookPagesLoading] = useState(false);
  const [facebookSavingPageId, setFacebookSavingPageId] = useState("");
  const [instagramAccounts, setInstagramAccounts] = useState<Array<{
    id: string;
    username: string;
    pageId: string;
    pageName: string;
    connected: boolean;
    socialAccountId: string | null;
  }>>([]);
  const [instagramLoading, setInstagramLoading] = useState(false);
  const [instagramSavingId, setInstagramSavingId] = useState("");
  const [instagramError, setInstagramError] = useState("");
  const [youtubeConnections, setYoutubeConnections] = useState<Array<{ channelId: string; channelTitle: string; connectedAt: string | null }>>([]);
  const [youtubeDisconnectingId, setYoutubeDisconnectingId] = useState("");
  const [youtubeLoading, setYoutubeLoading] = useState(false);
  const [youtubeError, setYoutubeError] = useState("");
  const [selectedSocialAccountId, setSelectedSocialAccountId] = useState("");

  const autoPilotRequestId = useRef(0);
  const [autoPilotEnabled, setAutoPilotEnabled] = useState(false);
  const [autoPilotStartTime, setAutoPilotStartTime] = useState("08:00");
  const [autoPilotEndTime, setAutoPilotEndTime] = useState("20:00");
  const [autoPilotCategorySettings, setAutoPilotCategorySettings] =
    useState<Record<string, CategorySetting>>({});
  const [autoPilotLoading, setAutoPilotLoading] = useState(false);
  const [autoPilotSaving, setAutoPilotSaving] = useState(false);
  const [autoPilotError, setAutoPilotError] = useState("");
  const [autoPilotSuccess, setAutoPilotSuccess] = useState("");
  const [autoPilotPreviewLoading, setAutoPilotPreviewLoading] = useState(false);
  const [autoPilotPreviewError, setAutoPilotPreviewError] = useState("");
  const [autoPilotPreview, setAutoPilotPreview] = useState<{
    previews: Array<{ category: string; mediaType: string; caption: string; proposedTime: string }>;
    errors: string[];
    readOnly: boolean;
    autoPilotEnabled: boolean;
    databaseQueueWrites: number;
    postsPublished: number;
    note: string;
  } | null>(null);

  const checkFacebookConnection = useCallback(async () => {
    await Promise.resolve();
    setFacebookLoading(true);
    setFacebookError("");

    try {
      const response = await fetch("/api/auth/facebook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        cache: "no-store",
      });

      const contentType = response.headers.get("content-type") ?? "";

      if (!response.ok || !contentType.includes("application/json")) {
        throw new Error(
          "Please sign in again, then retry the Facebook check."
        );
      }

      const result = await response.json();

      if (result.connected && result.page?.name) {
        setFacebookConnected(true);
        setFacebookPageName(result.page.name);
      } else {
        setFacebookConnected(false);
        setFacebookPageName("");
        throw new Error(
          result.error ||
            "Facebook Page connection could not be verified."
        );
      }
    } catch (checkError) {
      setFacebookConnected(false);
      setFacebookPageName("");

      setFacebookError(
        checkError instanceof Error
          ? checkError.message
          : "Could not check the Facebook connection."
      );
    } finally {
      setFacebookLoading(false);
    }
  }, []);

  const loadFacebookPages = useCallback(async () => {
    setFacebookPagesLoading(true);
    setFacebookError("");

    try {
      const response = await fetch("/api/auth/facebook", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Could not load Facebook Pages.");
      }

      const pages = (Array.isArray(result.pages) ? result.pages : []) as FacebookPageOption[];
      setFacebookPages(pages);
      setSelectedSocialAccountId((current) => {
        if (current && pages.some((page) => page.connected && page.socialAccountId === current)) return current;
        return pages.find((page) => page.connected && page.id === "1486405157887685")?.socialAccountId
          || pages.find((page) => page.connected)?.socialAccountId
          || "";
      });
    } catch (loadError) {
      setFacebookError(
        loadError instanceof Error
          ? loadError.message
          : "Could not load Facebook Pages."
      );
    } finally {
      setFacebookPagesLoading(false);
    }
  }, []);

  const saveFacebookPageConnection = useCallback(async (pageId: string) => {
    setFacebookSavingPageId(pageId);
    setFacebookError("");

    try {
      const response = await fetch("/api/auth/facebook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ pageId }),
      });
      const result = await response.json();

      if (!response.ok || !result.connected) {
        throw new Error(result.error || "Could not save this Facebook Page.");
      }

      await loadFacebookPages();
      setSuccess(`${result.page.name} connection saved.`);
    } catch (saveError) {
      setFacebookError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save this Facebook Page."
      );
    } finally {
      setFacebookSavingPageId("");
    }
  }, [loadFacebookPages]);

  const loadInstagramAccounts = useCallback(async () => {
    setInstagramLoading(true);
    setInstagramError("");

    try {
      const response = await fetch("/api/auth/instagram", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Could not load Instagram accounts.");
      }

      setInstagramAccounts(Array.isArray(result.accounts) ? result.accounts : []);
    } catch (loadError) {
      setInstagramError(
        loadError instanceof Error
          ? loadError.message
          : "Could not check Instagram access."
      );
    } finally {
      setInstagramLoading(false);
    }
  }, []);

  const saveInstagramConnection = useCallback(async (account: {
    id: string;
    pageId: string;
  }) => {
    setInstagramSavingId(account.id);
    setInstagramError("");

    try {
      const response = await fetch("/api/auth/instagram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({
          pageId: account.pageId,
          instagramAccountId: account.id,
        }),
      });
      const result = await response.json();

      if (!response.ok || !result.connected) {
        throw new Error(result.error || "Could not save this Instagram connection.");
      }

      await loadInstagramAccounts();
      setSuccess(`${result.account.username ? "@" + result.account.username : result.account.pageName} Instagram connection saved.`);
    } catch (saveError) {
      setInstagramError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save the Instagram connection."
      );
    } finally {
      setInstagramSavingId("");
    }
  }, [loadInstagramAccounts]);


  const loadYoutubeConnection = useCallback(async () => {
    setYoutubeLoading(true);
    setYoutubeError("");
    try {
      const response = await fetch("/api/auth/youtube/status", { method: "GET", credentials: "same-origin", cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not check YouTube connections.");
      setYoutubeConnections(Array.isArray(result.connections) ? result.connections : []);
    } catch (loadError) {
      setYoutubeError(loadError instanceof Error ? loadError.message : "Could not check YouTube connections.");
    } finally {
      setYoutubeLoading(false);
    }
  }, []);

  const disconnectYoutube = useCallback(async (channelId: string) => {
    if (!window.confirm("Disconnect this YouTube channel? Its content and publishing history will be kept.")) return;
    setYoutubeDisconnectingId(channelId);
    setYoutubeError("");
    try {
      const response = await fetch("/api/auth/youtube/status", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        credentials: "same-origin", cache: "no-store", body: JSON.stringify({ channelId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not disconnect this YouTube channel.");
      await loadYoutubeConnection();
      setSuccess("YouTube channel disconnected. Its content and history were kept.");
    } catch (disconnectError) {
      setYoutubeError(disconnectError instanceof Error ? disconnectError.message : "Could not disconnect this YouTube channel.");
    } finally {
      setYoutubeDisconnectingId("");
    }
  }, [loadYoutubeConnection]);

  const loadAutoPilotSettings = useCallback(async () => {
    if (!selectedSocialAccountId) return;
    const requestId = ++autoPilotRequestId.current;
    await Promise.resolve();
    setAutoPilotLoading(true);
    setAutoPilotError("");
    setAutoPilotSuccess("");

    try {
      const response = await fetch(`/api/auto-pilot/settings?socialAccountId=${encodeURIComponent(selectedSocialAccountId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      const result = await response.json();

      if (requestId !== autoPilotRequestId.current) return;
      if (!response.ok) {
        throw new Error(
          result.error || "Could not load Auto-Pilot settings."
        );
      }

      setAutoPilotEnabled(result.settings.enabled);
      setAutoPilotStartTime(
        String(result.settings.posting_start_time).slice(0, 5)
      );
      setAutoPilotEndTime(
        String(result.settings.posting_end_time).slice(0, 5)
      );

      const savedSettings: Record<string, CategorySetting> = {};

      for (const category of result.categories ?? []) {
        const saved = (result.categorySettings ?? []).find(
          (item: {
            category_id: string;
            posts_per_day: number;
            enabled: boolean;
          }) => item.category_id === category.id
        );

        savedSettings[category.id] = {
          postsPerDay: saved?.posts_per_day ?? 0,
          enabled: saved?.enabled ?? true,
        };
      }

      setAutoPilotCategorySettings(savedSettings);
    } catch (loadError) {
      if (requestId === autoPilotRequestId.current) {
        setAutoPilotError(
          loadError instanceof Error
            ? loadError.message
            : "Could not load Auto-Pilot settings."
        );
      }
    } finally {
      if (requestId === autoPilotRequestId.current) setAutoPilotLoading(false);
    }
  }, [
    selectedSocialAccountId,
    setAutoPilotEnabled,
    setAutoPilotStartTime,
    setAutoPilotEndTime,
    setAutoPilotCategorySettings,
    setAutoPilotLoading,
    setAutoPilotError,
    setAutoPilotSuccess,
  ]);

  const saveAutoPilotSettings = useCallback(async () => {
    setAutoPilotSaving(true);
    setAutoPilotError("");
    setAutoPilotSuccess("");

    try {
      const categorySettings = Object.entries(
        autoPilotCategorySettings
      ).map(([categoryId, settings]) => ({
        categoryId,
        postsPerDay: settings.postsPerDay,
        enabled: settings.enabled,
      }));

      const response = await fetch("/api/auto-pilot/settings", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          enabled: autoPilotEnabled,
          postingStartTime: autoPilotStartTime,
          postingEndTime: autoPilotEndTime,
          categorySettings,
          socialAccountId: selectedSocialAccountId,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error || "Could not save Auto-Pilot settings."
        );
      }

      setAutoPilotSuccess("Auto-Pilot settings saved successfully.");
    } catch (saveError) {
      setAutoPilotError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save Auto-Pilot settings."
      );
    } finally {
      setAutoPilotSaving(false);
    }
  }, [
    autoPilotCategorySettings,
    autoPilotEnabled,
    autoPilotStartTime,
    autoPilotEndTime,
    selectedSocialAccountId,
    setAutoPilotSuccess,
  ]);


  const runAutoPilotPreview = useCallback(async () => {
    setAutoPilotPreviewLoading(true);
    setAutoPilotPreviewError("");
    setAutoPilotPreview(null);

    try {
      const response = await fetch(`/api/auto-pilot/preview?socialAccountId=${encodeURIComponent(selectedSocialAccountId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json();

      if (!response.ok || !result.readOnly) {
        throw new Error(result.error || "Could not generate the safe preview.");
      }

      setAutoPilotPreview(result);
    } catch (previewError) {
      setAutoPilotPreviewError(
        previewError instanceof Error
          ? previewError.message
          : "Could not generate the safe preview."
      );
    } finally {
      setAutoPilotPreviewLoading(false);
    }
  }, [selectedSocialAccountId]);

  function updateCategorySetting(
    id: string,
    updates: Partial<CategorySetting>
  ) {
    setAutoPilotCategorySettings((current) => ({
      ...current,
      [id]: {
        postsPerDay: current[id]?.postsPerDay ?? 0,
        enabled: current[id]?.enabled ?? true,
        ...updates,
      },
    }));
  }

  // Resolve the workspace role independently of the selected Page. The Page list
  // is needed to select a Page, so waiting for a selected Page to load the role
  // creates a circular dependency on first visit.
  useEffect(() => {
    let active = true;

    async function loadWorkspaceRole() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: roleData } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .maybeSingle();

      if (active && roleData && ["owner", "admin", "editor"].includes(roleData.role)) {
        setApplicationRole(roleData.role as "owner" | "admin" | "editor");
      }
    }

    void loadWorkspaceRole();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isAdmin) return;

    const timer = window.setTimeout(() => {
      void checkFacebookConnection();
      void loadFacebookPages();
      void loadInstagramAccounts();
      void loadYoutubeConnection();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [isAdmin, checkFacebookConnection, loadFacebookPages, loadInstagramAccounts, loadYoutubeConnection]);

  useEffect(() => {
    if (isAdmin && selectedSocialAccountId) void loadAutoPilotSettings();
  }, [isAdmin, selectedSocialAccountId, loadAutoPilotSettings]);

  // Load categories, saved posts, and uploaded media.
  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      if (!selectedSocialAccountId) {
        setPosts([]);
        setMediaAssets([]);
        setPublishingHistory([]);
        setQueueEntries([]);
        setLoading(false);
        return;
      }

      const supabase = createClient();

      setLoading(true);
      setError("");

      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (!active) return;

      if (authError || !user) {
        setError("Your session could not be verified. Please sign in again.");
        setLoading(false);
        return;
      }

      const { data: categoryData, error: categoryError } =
        await supabase
          .from("content_categories")
          .select("id, name")
          .order("name");

      if (!active) return;

      if (categoryError) {
        setError("Could not load categories. Please refresh and try again.");
        setLoading(false);
        return;
      }

      const { data: roleData, error: roleError } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!active) return;

      if (roleError || !roleData || !["owner", "admin", "editor"].includes(roleData.role)) {
        setError("Your workspace role could not be verified. Please sign in again or contact the workspace owner.");
        setLoading(false);
        return;
      }

      setApplicationRole(roleData.role as "owner" | "admin" | "editor");

      const loadedCategories = (categoryData ?? []) as Category[];
      setCategories(loadedCategories);

      const { data: contentData, error: contentError } =
        await supabase
          .from("content")
          .select(
            "id, title, category_id, status, media_type, created_at, media_path, caption"
          )
          .eq("user_id", user.id)
          .eq("social_account_id", selectedSocialAccountId)
          .is("source_filename", null)
          .order("created_at", { ascending: false });

      if (!active) return;

      if (contentError) {
        setError("Could not load your content. Please refresh and try again.");
        setLoading(false);
        return;
      }

      const { data: imageData, error: imageError } =
        await supabase
          .from("content")
          .select("id, title, media_path, source_filename, media_type")
          .eq("user_id", user.id)
          .eq("social_account_id", selectedSocialAccountId)
          .in("media_type", ["image", "video"])
          .not("media_path", "is", null)
          .not("source_filename", "is", null)
          .order("created_at", { ascending: false });

      if (!active) return;

      if (imageError) {
        setError(
          "Could not load your Media Library. Please refresh and try again."
        );
        setLoading(false);
        return;
      }

      setMediaAssets((imageData ?? []) as MediaAsset[]);

      const { data: historyData, error: historyError } = await supabase
        .from("publishing_history")
        .select("id, content_id, platform, status, published_at, created_at")
        .eq("user_id", user.id)
        .eq("social_account_id", selectedSocialAccountId)
        .order("created_at", { ascending: false })
        .limit(100);

      if (!active) return;

      if (historyError) {
        setError("Could not load your publishing history. Please refresh and try again.");
        setLoading(false);
        return;
      }

      setPublishingHistory((historyData ?? []) as PublishingHistoryRow[]);

      const queueResponse = await fetch(`/api/publishing-queue?socialAccountId=${encodeURIComponent(selectedSocialAccountId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const queueResult = await queueResponse.json();

      if (!active) return;

      if (!queueResponse.ok) {
        setError(queueResult.error || "Could not load your publishing queue.");
        setLoading(false);
        return;
      }

      setQueueEntries((queueResult.items ?? []) as QueueEntry[]);

      const categoryMap = new Map(
        loadedCategories.map((category) => [
          category.id,
          category.name,
        ])
      );

      const loadedContent = (contentData ?? []) as ContentRow[];

      setPosts(
        loadedContent.map((item) => ({
          id: item.id,
          title: item.title,
          category: item.category_id
            ? categoryMap.get(item.category_id) ?? "Uncategorized"
            : "Uncategorized",
          status: item.status,
          date: new Date(item.created_at).toLocaleString("en-NG", {
            dateStyle: "medium",
            timeStyle: "short",
          }),
          mediaType: item.media_type,
          mediaPath: item.media_path,
          caption: item.caption,
        }))
      );

      setLoading(false);
    }

    void loadDashboard();

    return () => {
      active = false;
    };
  }, [selectedSocialAccountId]);

  // Generate an AI caption from the selected image or video using Gemini.
  async function generateCaption() {
    const selectedMedia = mediaAssets.find(
      (media) => media.id === selectedMediaId
    );

    if (!selectedMedia) {
      setError("Please select an image or video first.");
      return;
    }

    if (!["image", "video"].includes(selectedMedia.media_type)) {
      setError("Please select a supported image or video.");
      return;
    }

    setGeneratingCaption(true);
    setError("");
    setSuccess("");

    try {
      const response = await fetch("/api/ai/generate-caption", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        body: JSON.stringify({
          contentId: selectedMedia.id,
          socialAccountId: selectedSocialAccountId,
        }),
      });

      const result = await response.json();

      if (!response.ok || !result.success || !result.caption) {
        throw new Error(
          result.error || "Gemini could not generate a caption."
        );
      }

      setCaption(result.caption);
      setSuccess(
        "AI caption generated! Review it before saving your draft."
      );
    } catch (generationError) {
      setError(
        generationError instanceof Error
          ? generationError.message
          : "Could not generate an AI caption."
      );
    } finally {
      setGeneratingCaption(false);
    }
  }

  // Save a new Facebook post as a draft.
  async function addPost() {
    const selectedMedia = mediaAssets.find(
      (media) => media.id === selectedMediaId
    );

    if (!title.trim() || !selectedMedia || !caption.trim()) {
      setError(
        "Please enter a title, choose an image or video, and write a caption."
      );
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");

    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      setError("Please sign in again before saving content.");
      setSaving(false);
      return;
    }

    const { data, error: insertError } = await supabase
      .from("content")
      .insert({
        user_id: user.id,
        social_account_id: selectedSocialAccountId,
        title: title.trim(),
        category_id: categoryId || null,
        media_type: selectedMedia.media_type,
        media_path: selectedMedia.media_path,
        caption: caption.trim(),
        status: "draft",
      })
      .select(
        "id, title, category_id, status, media_type, created_at, media_path, caption"
      )
      .single();

    if (insertError) {
      setError("Could not save this draft. Please try again.");
      setSaving(false);
      return;
    }

    const savedContent = data as ContentRow;

    const categoryName =
      categories.find((item) => item.id === savedContent.category_id)
        ?.name ?? "Uncategorized";

    setPosts((current) => [
      {
        id: savedContent.id,
        title: savedContent.title,
        category: categoryName,
        status: savedContent.status,
        date: new Date(savedContent.created_at).toLocaleString("en-NG", {
          dateStyle: "medium",
          timeStyle: "short",
        }),
        mediaType: savedContent.media_type,
        mediaPath: savedContent.media_path,
        caption: savedContent.caption,
      },
      ...current,
    ]);

    setTitle("");
    setCategoryId("");
    setSelectedMediaId("");
    setCaption("");

    setShowModal(false);
    setActivePage("Content library");
    setSuccess("Your Facebook post draft has been saved.");
    setSaving(false);
  }

  async function cancelQueueItem(queueId: string) {
    const confirmed = window.confirm(
      "Cancel this scheduled item? It will not be sent to Facebook by the queue worker.",
    );
    if (!confirmed) return;

    setQueueActionId(queueId);
    setError("");
    setSuccess("");

    try {
      const response = await fetch("/api/publishing-queue", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queueId, action: "cancel", socialAccountId: selectedSocialAccountId }),
      });
      const result = await response.json();

      if (!response.ok) {
        setError(result.error || "Could not cancel this queue item.");
        return;
      }

      setQueueEntries((current) => current.filter((item) => item.id !== queueId));
      setSuccess("Queue item cancelled.");
    } catch (error) {
      console.error("Queue cancellation request failed:", error);
      setError("Could not cancel this queue item. Please try again.");
    } finally {
      setQueueActionId("");
    }
  }

  async function retryQueueItem(queueId: string) {
    const confirmed = window.confirm(
      "Retry this failed post? It will be placed back in the publishing queue.",
    );
    if (!confirmed) return;

    setQueueActionId(queueId);
    setError("");
    setSuccess("");

    try {
      const response = await fetch("/api/publishing-queue", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queueId, action: "retry", socialAccountId: selectedSocialAccountId }),
      });
      const result = await response.json();

      if (!response.ok) {
        setError(result.error || "Could not retry this queue item.");
        return;
      }

      setQueueEntries((current) =>
        current.map((item) =>
          item.id === queueId
            ? { ...item, status: "scheduled", scheduledAt: new Date().toISOString() }
            : item,
        ),
      );
      setSuccess("Queue item safely scheduled for retry.");
    } catch (error) {
      console.error("Queue retry request failed:", error);
      setError("Could not retry this queue item. Please try again.");
    } finally {
      setQueueActionId("");
    }
  }

  // Publish a saved image or video draft to Facebook.
  async function publishPost(postId: string) {
    const post = posts.find((item) => item.id === postId);

    if (
      !post ||
      post.status !== "draft" ||
      !post.mediaPath ||
      !post.caption?.trim()
    ) {
      setError(
        "This draft needs an image or video and caption before it can be published."
      );
      return;
    }

    if (!facebookConnected) {
      setError(
        "Facebook Page connection has not been verified. Check the connection first."
      );
      return;
    }

    const confirmed = window.confirm(
      post.mediaType === "video"
        ? "Publish this video and caption to the selected Facebook Page?"
        : "Publish this image and caption to the selected Facebook Page?"
    );

    if (!confirmed) return;

    setPublishingId(postId);
    setError("");
    setSuccess("");

    try {
      const response = await fetch(
        post.mediaType === "video"
          ? "/api/publish/facebook-video"
          : "/api/publish/facebook",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          credentials: "same-origin",
          body: JSON.stringify({
            contentId: postId,
            socialAccountId: selectedSocialAccountId,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(
          result.error || "Facebook publishing failed."
        );
      }

      setPosts((current) =>
        current.map((item) =>
          item.id === postId
            ? { ...item, status: "published" }
            : item
        )
      );

      setSuccess("Successfully published to the selected Facebook Page.");
    } catch (publishError) {
      setError(
        publishError instanceof Error
          ? publishError.message
          : "Could not publish this post."
      );
    } finally {
      setPublishingId("");
    }
  }

  // Delete a draft from Supabase.
  async function deletePost(postId: string) {
    const confirmed = window.confirm(
      "Are you sure you want to delete this content?"
    );

    if (!confirmed) return;

    setDeletingId(postId);
    setError("");
    setSuccess("");

    const supabase = createClient();

    const { error: deleteError } = await supabase
      .from("content")
      .delete()
      .eq("id", postId);

    if (deleteError) {
      setError("Could not delete this content. Please try again.");
      setDeletingId("");
      return;
    }

    setPosts((current) =>
      current.filter((post) => post.id !== postId)
    );

    setDeletingId("");
    setSuccess("Draft deleted.");
  }

  function openAddModal() {
    setError("");
    setSuccess("");
    setTitle("");
    setCategoryId("");
    setSelectedMediaId("");
    setCaption("");
    setShowModal(true);
  }

  const drafts = posts.filter((post) => post.status === "draft");
  const scheduled = posts.filter(
    (post) => post.status === "scheduled"
  ).length;
const totalDailyPosts = categories.reduce((total, category) => {
    const setting = autoPilotCategorySettings[category.id];
    return total + (
      setting?.enabled ? setting.postsPerDay : 0
    );
  }, 0);

  return (
    <main className="min-h-screen bg-[#080b12] text-white">
      <div className="flex min-h-screen">
        <aside className="hidden w-64 shrink-0 border-r border-white/10 bg-[#0c111b] p-5 lg:flex lg:flex-col">
          <div className="mb-10">
            <p className="text-xl font-black tracking-wider">
              BGAME<span className="text-blue-500">WORLD</span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              SOCIAL MEDIA MANAGER
            </p>
          </div>

          <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-slate-500">
            Workspace
          </p>

          <nav className="space-y-1">
            {visibleNavigation.map((item) => (
              <button
                key={item.name}
                onClick={() => {
                  if (item.name === "Upload media") {
                    window.location.href = "/media-library";
                    return;
                  }
                  setActivePage(item.name);
                }}
                className={`flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm transition ${
                  activePage === item.name
                    ? "bg-blue-600/15 font-semibold text-blue-400"
                    : "text-slate-400 hover:bg-white/5 hover:text-white"
                }`}
              >
                <span className="text-lg">{item.icon}</span>
                {item.name}
              </button>
            ))}
          </nav>

          <div className="mt-auto rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <p className="text-sm font-semibold">Publishing status</p>
            <p className="mt-2 text-xs text-slate-400">
              {facebookConnected
                ? "Your Facebook Page is connected."
                : "Check your Facebook Page connection."}
            </p>
            <div className="mt-4 h-1.5 rounded-full bg-slate-800">
              <div
                className={`h-1.5 rounded-full ${
                  facebookConnected
                    ? "w-full bg-emerald-500"
                    : "w-1/3 bg-blue-500"
                }`}
              />
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {facebookConnected ? "Facebook connected" : "Connection pending"}
            </p>
          </div>
        </aside>

        <section className="min-w-0 flex-1">
          <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 px-5 py-5 md:px-8">
            <div>
              <p className="text-sm text-slate-500">
                BGameWorld / Workspace
              </p>
              <h1 className="mt-1 text-xl font-bold">
                {activePage}
              </h1>
              <label className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                Facebook Page
                <select
                  value={selectedSocialAccountId}
                  onChange={(event) => {
                    autoPilotRequestId.current += 1;
                    setAutoPilotLoading(true);
                    setAutoPilotEnabled(false);
                    setAutoPilotStartTime("08:00");
                    setAutoPilotEndTime("20:00");
                    setSelectedSocialAccountId(event.target.value);
                    setPosts([]);
                    setMediaAssets([]);
                    setPublishingHistory([]);
                    setQueueEntries([]);
                    setAutoPilotCategorySettings({});
                    setAutoPilotPreview(null);
                    setAutoPilotError("");
                    setAutoPilotSuccess("");
                    setError("");
                    setSuccess("");
                  }}
                  disabled={facebookPagesLoading || facebookPages.filter((page) => page.connected && page.socialAccountId).length === 0}
                  className="rounded-lg border border-white/10 bg-[#080b12] px-3 py-2 text-sm text-white"
                >
                  {facebookPages.filter((page) => page.connected && page.socialAccountId).map((page) => (
                    <option key={page.socialAccountId!} value={page.socialAccountId!}>{page.name}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center gap-3">
              <span className="hidden text-sm text-slate-400 sm:block">
                WAT · Africa/Lagos
              </span>
              {applicationRole === "owner" && (
                <Link
                  href="/users"
                  className="rounded-xl border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:border-blue-500 hover:text-white"
                >
                  Manage users
                </Link>
              )}
              <LogoutButton />
            </div>
          </header>

          <div className="border-b border-white/10 px-4 py-3 lg:hidden">
            <div className="flex gap-2 overflow-x-auto">
              {navigation.map((item) => (
                <button
                  key={item.name}
                  onClick={() => {
                  if (item.name === "Upload media") {
                    window.location.href = "/media-library";
                    return;
                  }
                  setActivePage(item.name);
                }}
                  className={`shrink-0 rounded-lg px-3 py-2 text-xs ${
                    activePage === item.name
                      ? "bg-blue-600 text-white"
                      : "bg-white/5 text-slate-400"
                  }`}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>

          <div className="mx-auto max-w-7xl space-y-7 p-5 md:p-8">
            {error && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                {error}
              </div>
            )}

            {success && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-300">
                {success}
              </div>
            )}

            {activePage === "Overview" && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-2xl font-bold">
                      Welcome back 👋
                    </h2>
                    <p className="mt-1 text-sm text-slate-400">
                      Here&apos;s what&apos;s happening with your content.
                    </p>
                  </div>

                  <button
                    onClick={openAddModal}
                    className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold hover:bg-blue-500"
                  >
                    + Create Facebook post
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  {[
                    ["Total content", posts.length, "Saved in your library"],
                    ["Scheduled posts", scheduled, "Waiting to publish"],
                    [
                      "Connected accounts",
                      String(facebookPages.filter((page) => page.connected).length),
                      facebookPages.filter((page) => page.connected).length === 1
                        ? "Facebook Page connected"
                        : "Facebook Pages connected",
                    ],
                    ["Drafts", drafts.length, "Saved for publishing"],
                  ].map(([label, value, description]) => (
                    <div
                      key={String(label)}
                      className="rounded-2xl border border-white/10 bg-[#111827] p-5"
                    >
                      <p className="text-sm text-slate-400">{label}</p>
                      <p className="mt-3 text-3xl font-bold">{value}</p>
                      <p className="mt-2 text-xs text-slate-500">
                        {description}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="grid gap-5 xl:grid-cols-3">
                  <div className="rounded-2xl border border-white/10 bg-[#111827] p-6 xl:col-span-2">
                    <div className="mb-5 flex items-center justify-between">
                      <div>
                        <h3 className="font-semibold">
                          Recently added content
                        </h3>
                        <p className="mt-1 text-xs text-slate-500">
                          Your latest saved posts
                        </p>
                      </div>

                      <button
                        onClick={() => setActivePage("Content library")}
                        className="text-sm text-blue-400 hover:text-blue-300"
                      >
                        View library →
                      </button>
                    </div>

                    {loading ? (
                      <p className="text-sm text-slate-400">
                        Loading your content...
                      </p>
                    ) : posts.length === 0 ? (
                      <p className="text-sm text-slate-400">
                        Your library is empty. Create your first Facebook post.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {posts.slice(0, 5).map((post) => (
                          <div
                            key={post.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-4"
                          >
                            <div>
                              <p className="text-sm font-medium">
                                {post.title}
                              </p>
                              <p className="mt-1 text-xs text-slate-500">
                                {post.category} · {post.mediaType} · {post.date}
                              </p>
                            </div>

                            <span className="rounded-full bg-blue-500/10 px-3 py-1 text-xs capitalize text-blue-400">
                              {post.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-white/10 bg-[#111827] p-6">
                    <h3 className="font-semibold">Your content mix</h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Saved content by category
                    </p>

                    <div className="mt-7 space-y-5">
                      {categories.map((category, index) => {
                        const count = posts.filter(
                          (post) => post.category === category.name
                        ).length;

                        const percentage =
                          posts.length > 0
                            ? (count / posts.length) * 100
                            : 0;

                        return (
                          <div key={category.id}>
                            <div className="mb-2 flex justify-between text-sm">
                              <span>{category.name}</span>
                              <span className="text-slate-400">
                                {count}
                              </span>
                            </div>

                            <div className="h-2 rounded-full bg-slate-800">
                              <div
                                className={`h-2 rounded-full ${
                                  index % 2 === 0
                                    ? "bg-blue-500"
                                    : "bg-purple-500"
                                }`}
                                style={{ width: `${percentage}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}

                      {categories.length === 0 && (
                        <p className="text-sm text-slate-400">
                          No categories found.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {activePage !== "Overview" && (
              <div className="rounded-2xl border border-white/10 bg-[#111827] p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-xl font-bold">{activePage}</h2>
                    <p className="mt-2 text-sm text-slate-400">
                      Manage your BGameWorld social content.
                    </p>
                  </div>

                  {(activePage === "Content library" ||
                    activePage === "Publishing queue") && (
                    <button
                      onClick={openAddModal}
                      className="rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold hover:bg-blue-500"
                    >
                      + Create Facebook post
                    </button>
                  )}
                </div>

                {isAdmin && activePage === "Auto-Pilot" && (
                  <div className="mt-6 space-y-6">
                    <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <h3 className="font-semibold">Daily Auto-Pilot</h3>
                          <p className="mt-1 text-sm text-slate-400">
                            Configure how your Facebook content should be
                            scheduled throughout the day.
                          </p>
                        </div>

                        <label className="flex cursor-pointer items-center gap-3">
                          <span className="text-sm text-slate-300">
                            {autoPilotEnabled ? "Enabled" : "Disabled"}
                          </span>
                          <input
                            type="checkbox"
                            checked={autoPilotEnabled}
                            onChange={(event) => {
                              setAutoPilotEnabled(event.target.checked);
                              setAutoPilotSuccess("");
                            }}
                            className="h-5 w-5 accent-blue-500"
                          />
                        </label>
                      </div>
                    </div>


                    <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <h3 className="font-semibold">Safe Auto-Pilot Preview</h3>
                          <p className="mt-1 text-sm text-slate-400">
                            Generate sample captions and proposed posting times. This preview does not add queue items or publish posts.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={runAutoPilotPreview}
                          disabled={autoPilotPreviewLoading || autoPilotLoading}
                          className="rounded-xl border border-purple-400/40 bg-purple-500/15 px-5 py-3 text-sm font-semibold text-purple-200 hover:bg-purple-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {autoPilotPreviewLoading ? "Generating preview..." : "Generate Preview"}
                        </button>
                      </div>

                      {autoPilotPreviewError && (
                        <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
                          {autoPilotPreviewError}
                        </p>
                      )}

                      {autoPilotPreview && (
                        <div className="mt-5 space-y-4">
                          <div className="flex flex-wrap gap-3 text-xs">
                            <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-emerald-300">Read-only preview</span>
                            <span className="rounded-full bg-white/5 px-3 py-1 text-slate-300">Queue writes: {autoPilotPreview.databaseQueueWrites}</span>
                            <span className="rounded-full bg-white/5 px-3 py-1 text-slate-300">Published: {autoPilotPreview.postsPublished}</span>
                            <span className="rounded-full bg-white/5 px-3 py-1 text-slate-300">Auto-Pilot: {autoPilotPreview.autoPilotEnabled ? "On" : "Off"}</span>
                          </div>

                          {autoPilotPreview.previews.length === 0 ? (
                            <p className="text-sm text-slate-300">
                              No preview slots are available right now. Try again during the configured posting window (8:00 AM–8:00 PM WAT).
                            </p>
                          ) : (
                            autoPilotPreview.previews.map((item, index) => (
                              <div key={index} className="rounded-lg border border-white/10 bg-black/20 p-4">
                                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-semibold uppercase tracking-wide text-purple-300">{item.category} · {item.mediaType}</span>
                                  <span className="text-xs text-slate-400">
                                    {new Date(item.proposedTime).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" })} WAT
                                  </span>
                                </div>
                                <p className="text-sm leading-6 text-slate-200">{item.caption}</p>
                              </div>
                            ))
                          )}

                          {autoPilotPreview.errors.length > 0 && (
                            <p className="text-sm text-amber-300">{autoPilotPreview.errors.join(" ")}</p>
                          )}
                          <p className="text-xs text-slate-500">{autoPilotPreview.note}</p>
                        </div>
                      )}
                    </div>

                    {autoPilotError && (
                      <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                        {autoPilotError}
                      </div>
                    )}

                    {autoPilotSuccess && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-300">
                        {autoPilotSuccess}
                      </div>
                    )}

                    {autoPilotLoading ? (
                      <p className="text-sm text-slate-400">
                        Loading your Auto-Pilot settings...
                      </p>
                    ) : (
                      <>
                        <div>
                          <h3 className="mb-3 font-semibold">
                            Daily content distribution
                          </h3>
                          <p className="mb-4 text-sm text-slate-400">
                            Choose how many posts should be published from
                            each category every day. Set a quantity of zero
                            to exclude a category.
                          </p>

                          <div className="space-y-3">
                            {categories.map((category) => {
                              const setting =
                                autoPilotCategorySettings[category.id] ?? {
                                  postsPerDay: 0,
                                  enabled: true,
                                };

                              return (
                                <div
                                  key={category.id}
                                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.03] p-5"
                                >
                                  <div>
                                    <p className="font-medium">
                                      {category.name}
                                    </p>
                                    <p className="mt-1 text-xs text-slate-500">
                                      Daily publishing quantity
                                    </p>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-4">
                                    <label className="flex items-center gap-2 text-sm text-slate-400">
                                      <input
                                        type="checkbox"
                                        checked={setting.enabled}
                                        onChange={(event) =>
                                          updateCategorySetting(category.id, {
                                            enabled: event.target.checked,
                                          })
                                        }
                                        className="h-4 w-4 accent-blue-500"
                                      />
                                      Active
                                    </label>

                                    <input
                                      type="number"
                                      min="0"
                                      max="50"
                                      step="1"
                                      value={setting.postsPerDay}
                                      onChange={(event) =>
                                        updateCategorySetting(category.id, {
                                          postsPerDay: Math.max(
                                            0,
                                            Math.min(
                                              50,
                                              Number(event.target.value) || 0
                                            )
                                          ),
                                        })
                                      }
                                      disabled={!setting.enabled}
                                      className="w-24 rounded-lg border border-white/10 bg-[#080b12] px-3 py-2 text-center text-sm outline-none focus:border-blue-500 disabled:opacity-40"
                                    />
                                    <span className="text-xs text-slate-500">
                                      posts/day
                                    </span>
                                  </div>
                                </div>
                              );
                            })}

                            {categories.length === 0 && (
                              <p className="text-sm text-slate-400">
                                No categories were found in your database.
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5">
                          <h3 className="font-semibold">
                            Daily publishing hours
                          </h3>
                          <p className="mt-1 text-sm text-slate-400">
                            Set the hours within which your daily posts
                            should be distributed.
                          </p>

                          <div className="mt-5 grid gap-4 sm:grid-cols-2">
                            <div>
                              <label
                                htmlFor="auto-pilot-start"
                                className="mb-2 block text-sm text-slate-300"
                              >
                                Start time
                              </label>
                              <input
                                id="auto-pilot-start"
                                type="time"
                                value={autoPilotStartTime}
                                onChange={(event) =>
                                  setAutoPilotStartTime(event.target.value)
                                }
                                className="w-full rounded-lg border border-white/10 bg-[#080b12] px-4 py-3 text-sm"
                              />
                            </div>

                            <div>
                              <label
                                htmlFor="auto-pilot-end"
                                className="mb-2 block text-sm text-slate-300"
                              >
                                End time
                              </label>
                              <input
                                id="auto-pilot-end"
                                type="time"
                                value={autoPilotEndTime}
                                onChange={(event) =>
                                  setAutoPilotEndTime(event.target.value)
                                }
                                className="w-full rounded-lg border border-white/10 bg-[#080b12] px-4 py-3 text-sm"
                              />
                            </div>
                          </div>

                          <p className="mt-3 text-xs text-slate-500">
                            Timezone: Africa/Lagos (WAT, UTC+1).
                          </p>
                        </div>

                        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5">
                          <h3 className="font-semibold">Daily summary</h3>
                          <div className="mt-3 flex items-center justify-between">
                            <span className="text-sm text-slate-400">
                              Planned daily posts
                            </span>
                            <span className="text-2xl font-bold">
                              {totalDailyPosts}
                            </span>
                          </div>
                          <p className="mt-2 text-xs text-slate-500">
                            This is your configured daily target, not a
                            confirmation that posts are already scheduled.
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5">
                          <p className="max-w-xl text-xs text-slate-500">
                            Saving these settings does not start publishing
                            immediately. The scheduling and publishing
                            automation will be connected and tested separately.
                          </p>

                          <button
                            type="button"
                            onClick={saveAutoPilotSettings}
                            disabled={autoPilotSaving || autoPilotLoading}
                            className="rounded-xl bg-blue-600 px-6 py-3 text-sm font-semibold hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {autoPilotSaving
                              ? "Saving settings..."
                              : "Save Auto-Pilot settings"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {isAdmin && activePage === "Social accounts" && (
                  <div className="mt-6 grid gap-4 md:grid-cols-2">
                    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="font-semibold">Facebook Page</h3>

                        <span
                          className={`rounded-full px-3 py-1 text-xs ${
                            facebookLoading
                              ? "bg-blue-500/10 text-blue-300"
                              : facebookConnected
                                ? "bg-emerald-500/10 text-emerald-400"
                                : "bg-amber-500/10 text-amber-400"
                          }`}
                        >
                          {facebookLoading
                            ? "Checking..."
                            : facebookConnected
                              ? "Connected"
                              : "Not connected"}
                        </span>
                      </div>

                      <p className="mt-3 text-sm text-slate-400">
                        {facebookLoading
                          ? "Checking your Facebook Page connection..."
                          : facebookConnected
                            ? facebookPageName
                            : facebookError ||
                              "Facebook Page connection has not been verified."}
                      </p>

                      <button
                        type="button"
                        onClick={checkFacebookConnection}
                        disabled={facebookLoading}
                        className="mt-5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {facebookLoading
                          ? "Checking..."
                          : "Check connection"}
                      </button>
                    </div>

                    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 md:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-semibold">Available Facebook Pages</h3>
                          <p className="mt-1 text-sm text-slate-400">
                            Pages the configured Meta system user can access. Saving a connection does not switch the dashboard or change existing publishing settings.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={loadFacebookPages}
                          disabled={facebookPagesLoading}
                          className="rounded-lg border border-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/5 disabled:opacity-50"
                        >
                          {facebookPagesLoading ? "Refreshing..." : "Refresh Pages"}
                        </button>
                      </div>

                      {facebookPagesLoading && facebookPages.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">Loading Pages from Meta...</p>
                      ) : facebookPages.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">
                          No accessible Pages are listed yet. Check the Meta system-user Page access, then refresh.
                        </p>
                      ) : (
                        <div className="mt-4 divide-y divide-white/10">
                          {facebookPages.map((page) => (
                            <div key={page.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                              <div className="min-w-0">
                                <p className="font-medium">{page.name}</p>
                                <p className="mt-1 text-xs text-slate-500">Page ID: {page.id}</p>
                                {page.tasks.length > 0 && (
                                  <p className="mt-1 text-xs text-slate-500">
                                    Meta permissions: {page.tasks.join(", ")}
                                  </p>
                                )}
                              </div>
                              {page.connected ? (
                                <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs text-emerald-400">
                                  Connection saved
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => saveFacebookPageConnection(page.id)}
                                  disabled={Boolean(facebookSavingPageId)}
                                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {facebookSavingPageId === page.id ? "Saving..." : "Save Page connection"}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {facebookError && (
                        <p role="alert" className="mt-3 text-sm text-amber-300">{facebookError}</p>
                      )}
                    </div>

                    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 md:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-semibold">Instagram Business</h3>
                          <p className="mt-1 text-sm text-slate-400">
                            Instagram professional accounts linked to your accessible Facebook Pages.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={loadInstagramAccounts}
                          disabled={instagramLoading}
                          className="rounded-lg border border-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/5 disabled:opacity-50"
                        >
                          {instagramLoading ? "Checking..." : "Check Instagram"}
                        </button>
                      </div>

                      {instagramLoading && instagramAccounts.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">Checking Meta for linked Instagram accounts...</p>
                      ) : instagramAccounts.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">
                          No linked Instagram professional accounts were found. The Instagram account must be Business or Creator and linked to a Facebook Page.
                        </p>
                      ) : (
                        <div className="mt-4 divide-y divide-white/10">
                          {instagramAccounts.map((account) => (
                            <div key={account.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                              <div className="min-w-0">
                                <p className="font-medium">{account.username ? `@${account.username}` : "Instagram account"}</p>
                                <p className="mt-1 text-xs text-slate-500">Linked Facebook Page: {account.pageName}</p>
                              </div>
                              {account.connected ? (
                                <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs text-emerald-400">
                                  Connection saved
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => saveInstagramConnection({ id: account.id, pageId: account.pageId })}
                                  disabled={Boolean(instagramSavingId)}
                                  className="rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold hover:bg-pink-500 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {instagramSavingId === account.id ? "Saving..." : "Connect Instagram"}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {instagramError && (
                        <p role="alert" className="mt-3 text-sm text-amber-300">{instagramError}</p>
                      )}
                    </div>

                    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-5 md:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-semibold">YouTube Channels</h3>
                          <p className="mt-1 text-sm text-slate-400">Connect and manage multiple YouTube channels.</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={loadYoutubeConnection} disabled={youtubeLoading} className="rounded-lg border border-white/15 px-4 py-2 text-sm font-semibold hover:bg-white/5 disabled:opacity-50">
                            {youtubeLoading ? "Checking..." : "Refresh"}
                          </button>
                          <a href="/api/auth/youtube" className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500">
                            + Connect another YouTube account
                          </a>
                        </div>
                      </div>
                      {youtubeLoading && youtubeConnections.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">Loading connected channels...</p>
                      ) : youtubeConnections.length === 0 ? (
                        <p className="mt-4 text-sm text-slate-400">No YouTube channels connected yet.</p>
                      ) : (
                        <div className="mt-4 divide-y divide-white/10">
                          {youtubeConnections.map((connection) => (
                            <div key={connection.channelId} className="flex flex-wrap items-center justify-between gap-3 py-4">
                              <div className="min-w-0">
                                <p className="font-medium">{connection.channelTitle || "YouTube channel"}</p>
                                <p className="mt-1 text-xs text-emerald-400">Connected</p>
                                <p className="mt-1 text-xs text-slate-500">Channel ID: {connection.channelId}</p>
                              </div>
                              <button type="button" onClick={() => disconnectYoutube(connection.channelId)} disabled={Boolean(youtubeDisconnectingId)} className="rounded-lg border border-red-500/30 px-3 py-2 text-sm text-red-300 hover:bg-red-500/10 disabled:opacity-50">
                                {youtubeDisconnectingId === connection.channelId ? "Disconnecting..." : "Disconnect"}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      {youtubeError && <p role="alert" className="mt-3 text-sm text-amber-300">{youtubeError}</p>}
                    </div>
                  </div>
                )}

                {activePage === "Publishing history" && (
                  <div className="mt-6 space-y-3">
                    {loading ? (
                      <p className="text-sm text-slate-400">Loading your publishing history...</p>
                    ) : publishingHistory.length === 0 ? (
                      <p className="text-sm text-slate-400">Your publishing activity will appear here.</p>
                    ) : (
                      publishingHistory.map((entry) => {
                        const relatedPost = posts.find((post) => post.id === entry.content_id);
                        const eventDate = entry.published_at ?? entry.created_at;
                        const normalizedStatus = entry.status.toLowerCase();
                        const statusLabel = normalizedStatus.replaceAll("_", " ");
                        const isSuccess = normalizedStatus === "published" || normalizedStatus === "success";

                        return (
                          <div key={entry.id} className="rounded-xl border border-white/5 bg-white/[0.03] p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{relatedPost?.title ?? "Post activity"}</p>
                                <p className="mt-1 text-xs text-slate-500">
                                  {entry.platform} · {new Date(eventDate).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}
                                </p>
                              </div>
                              <span className={`rounded-full px-3 py-1 text-xs capitalize ${isSuccess ? "bg-emerald-500/10 text-emerald-400" : "bg-amber-500/10 text-amber-300"}`}>
                                {statusLabel}
                              </span>
                            </div>
                            {!isSuccess && (
                              <p className="mt-2 text-xs text-slate-400">
                                This publishing attempt did not complete successfully. Check your Page connection and post, then review before retrying.
                              </p>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {activePage === "Calendar" && (
                  <p className="mt-6 text-sm text-slate-400">
                    Your publishing calendar will appear here.
                  </p>
                )}

                {activePage === "Content library" && (
                  <div className="mt-6 space-y-3">
                    {loading ? (
                      <p className="text-sm text-slate-400">Loading your content...</p>
                    ) : posts.length === 0 ? (
                      <p className="text-sm text-slate-400">No content found. Click Create Facebook post to begin.</p>
                    ) : (
                      posts.map((post) => (
                        <div key={post.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-4">
                          <div className="min-w-0">
                            <p className="text-sm font-medium">{post.title}</p>
                            <p className="mt-1 text-xs text-slate-500">{post.category} · {post.mediaType} · {post.date}</p>
                            {post.caption && <p className="mt-2 max-w-xl text-xs text-slate-400">{post.caption}</p>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-white/5 px-3 py-1 text-xs capitalize text-slate-300">{post.status}</span>
                            {isAdmin && post.status === "draft" && post.mediaPath && post.caption?.trim() && (
                              <button onClick={() => publishPost(post.id)} disabled={publishingId === post.id || !facebookConnected} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40">
                                {publishingId === post.id ? "Publishing..." : "Publish to Facebook"}
                              </button>
                            )}
                            {post.status === "draft" && (
                              <button onClick={() => deletePost(post.id)} disabled={deletingId === post.id || publishingId === post.id} className="rounded-lg px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-50">
                                {deletingId === post.id ? "Deleting..." : "Delete"}
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activePage === "Publishing queue" && (
                  <div className="mt-6 space-y-3">
                    {loading ? (
                      <p className="text-sm text-slate-400">Loading your publishing queue...</p>
                    ) : queueEntries.length === 0 ? (
                      <p className="text-sm text-slate-400">You have no scheduled or pending publishing items.</p>
                    ) : (
                      queueEntries.map((entry) => {
                        const status = entry.status.toLowerCase().replaceAll("_", " ");
                        return (
                          <div key={entry.id} className="rounded-xl border border-white/5 bg-white/[0.03] p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{entry.title}</p>
                                <p className="mt-1 text-xs text-slate-500">{entry.mediaType} · Scheduled for {new Date(entry.scheduledAt).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}</p>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="rounded-full bg-white/5 px-3 py-1 text-xs capitalize text-slate-300">{status}</span>
                                {isAdmin && entry.status === "failed" && (
                                  <button
                                    onClick={() => retryQueueItem(entry.id)}
                                    disabled={queueActionId === entry.id || !autoPilotEnabled}
                                    title={!autoPilotEnabled ? "Turn on Auto-Pilot before retrying" : "Retry this failed post"}
                                    className="rounded-lg border border-blue-500/30 px-3 py-1.5 text-xs text-blue-300 hover:bg-blue-500/10 disabled:opacity-50"
                                  >
                                    {queueActionId === entry.id ? "Retrying..." : "Retry"}
                                  </button>
                                )}
                                {(entry.status === "scheduled" || entry.status === "failed") && (
                                  <button
                                    onClick={() => cancelQueueItem(entry.id)}
                                    disabled={queueActionId === entry.id}
                                    className="rounded-lg border border-red-500/30 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                                  >
                                    {queueActionId === entry.id ? "Working..." : "Cancel"}
                                  </button>
                                )}
                              </div>
                            </div>
                            {entry.attempts > 0 && <p className="mt-2 text-xs text-slate-500">Publishing attempts: {entry.attempts}</p>}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4">
          <div className="my-auto w-full max-w-lg rounded-2xl border border-white/10 bg-[#111827] p-6 shadow-2xl">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="text-xl font-bold">
                Create Facebook post
              </h2>

              <button
                onClick={() => setShowModal(false)}
                disabled={saving || generatingCaption}
                className="text-xl text-slate-400 hover:text-white disabled:opacity-40"
              >
                ×
              </button>
            </div>

            <label className="mb-2 block text-sm text-slate-300">
              Post title
            </label>

            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Enter your post title"
              className="mb-5 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm outline-none focus:border-blue-500"
            />

            <label className="mb-2 block text-sm text-slate-300">
              Category
            </label>

            <select
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
              className="mb-5 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm"
            >
              <option value="">Uncategorized</option>

              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>

            <label className="mb-2 block text-sm text-slate-300">
              Choose media from Media Library
            </label>

            <select
              value={selectedMediaId}
              onChange={(event) => {
                setSelectedMediaId(event.target.value);
                setError("");
                setSuccess("");
              }}
              className="mb-3 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm"
            >
              <option value="">Select an uploaded image or video</option>

              {mediaAssets.map((media) => (
                <option key={media.id} value={media.id}>
                  {media.source_filename || media.title} ({media.media_type})
                </option>
              ))}
            </select>

            <p className="mb-5 text-xs text-slate-500">
              {mediaAssets.length === 0
                ? "No uploaded media found. Upload an image or video in the Media Library first."
                : `${mediaAssets.length} uploaded image(s) and video(s) available.`}{" "}
              <a
                href="/media-library"
                className="text-blue-400 hover:text-blue-300"
              >
                Open Media Library
              </a>
            </p>

            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
              <label className="block text-sm text-slate-300">
                Facebook caption
              </label>

              <button
                type="button"
                onClick={generateCaption}
                disabled={
                  !selectedMediaId ||
                  generatingCaption ||
                  saving ||
                  !mediaAssets.find(
                    (media) => media.id === selectedMediaId
                  )
                }
                className="rounded-lg border border-purple-500/40 bg-purple-500/10 px-3 py-2 text-xs font-semibold text-purple-300 hover:bg-purple-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {generatingCaption
                  ? "✨ Generating caption..."
                  : "✨ Generate AI Caption"}
              </button>
            </div>

            <textarea
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
              placeholder="Write your caption or generate one with AI..."
              rows={5}
              className="mb-6 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm outline-none focus:border-blue-500"
            />

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowModal(false)}
                disabled={saving || generatingCaption}
                className="rounded-xl border border-white/10 px-4 py-3 text-sm text-slate-300 disabled:opacity-40"
              >
                Cancel
              </button>

              <button
                onClick={addPost}
                disabled={
                  !title.trim() ||
                  !selectedMediaId ||
                  !caption.trim() ||
                  saving ||
                  generatingCaption
                }
                className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold disabled:opacity-40"
              >
                {saving ? "Saving..." : "Save draft"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
