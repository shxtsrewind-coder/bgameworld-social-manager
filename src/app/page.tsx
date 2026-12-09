
"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import LogoutButton from "@/components/logout-button";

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
};

type Post = {
  id: string;
  title: string;
  category: string;
  status: string;
  date: string;
  mediaType: string;
};

const navigation = [
  { name: "Overview", icon: "◫" },
  { name: "Content library", icon: "▤" },
  { name: "Publishing queue", icon: "◷" },
  { name: "Calendar", icon: "▦" },
  { name: "Social accounts", icon: "◎" },
  { name: "Publishing history", icon: "↗" },
];

export default function Dashboard() {
  const [activePage, setActivePage] = useState("Overview");
  const [posts, setPosts] = useState<Post[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [mediaType, setMediaType] = useState("video");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  const [error, setError] = useState("");

  // Load categories and content from Supabase
  useEffect(() => {
    let active = true;

    async function loadDashboard() {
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
        setError("Could not load categories: " + categoryError.message);
        setLoading(false);
        return;
      }

      const loadedCategories = (categoryData ?? []) as Category[];

      setCategories(loadedCategories);

      const { data: contentData, error: contentError } =
        await supabase
          .from("content")
          .select("id, title, category_id, status, media_type, created_at")
          .order("created_at", { ascending: false });

      if (!active) return;

      if (contentError) {
        setError("Could not load content: " + contentError.message);
        setLoading(false);
        return;
      }

      const loadedContent = (contentData ?? []) as ContentRow[];

      const categoryMap = new Map(
        loadedCategories.map((category) => [
          category.id,
          category.name,
        ])
      );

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
        }))
      );

      setLoading(false);
    }

    loadDashboard();

    return () => {
      active = false;
    };
  }, []);

  // Save a new draft to Supabase
  async function addPost() {
    if (!title.trim()) return;

    setSaving(true);
    setError("");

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
        title: title.trim(),
        category_id: categoryId || null,
        media_type: mediaType,
        status: "draft",
      })
      .select("id, title, category_id, status, media_type, created_at")
      .single();

    if (insertError) {
      setError("Could not save draft: " + insertError.message);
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
      },
      ...current,
    ]);

    setTitle("");
    setCategoryId("");
    setMediaType("video");
    setShowModal(false);
    setActivePage("Content library");
    setSaving(false);
  }

  // Delete a draft from Supabase
  async function deletePost(postId: string) {
    const confirmed = window.confirm(
      "Are you sure you want to delete this content?"
    );

    if (!confirmed) return;

    setDeletingId(postId);
    setError("");

    const supabase = createClient();

    const { error: deleteError } = await supabase
      .from("content")
      .delete()
      .eq("id", postId);

    if (deleteError) {
      setError("Could not delete content: " + deleteError.message);
      setDeletingId("");
      return;
    }

    setPosts((current) =>
      current.filter((post) => post.id !== postId)
    );

    setDeletingId("");
  }

  const drafts = posts.filter((post) => post.status === "draft");
  const readyPosts = posts.filter((post) => post.status === "ready");
  const scheduled = posts.filter(
    (post) => post.status === "scheduled"
  ).length;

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
            {navigation.map((item) => (
              <button
                key={item.name}
                onClick={() => setActivePage(item.name)}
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
              Your publishing workspace is ready for setup.
            </p>
            <div className="mt-4 h-1.5 rounded-full bg-slate-800">
              <div className="h-1.5 w-1/3 rounded-full bg-blue-500" />
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Account connections pending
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
            </div>

            <div className="flex items-center gap-3">
              <span className="hidden text-sm text-slate-400 sm:block">
                WAT · Africa/Lagos
              </span>
              <LogoutButton />
            </div>
          </header>

          <div className="border-b border-white/10 px-4 py-3 lg:hidden">
            <div className="flex gap-2 overflow-x-auto">
              {navigation.map((item) => (
                <button
                  key={item.name}
                  onClick={() => setActivePage(item.name)}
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

            {activePage === "Overview" && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-2xl font-bold">
                      Welcome back 👋
                    </h2>
                    <p className="mt-1 text-sm text-slate-400">
                      Here's what's happening with your content.
                    </p>
                  </div>

                  <button
                    onClick={() => setShowModal(true)}
                    className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold hover:bg-blue-500"
                  >
                    + Add content
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  {[
                    ["Total content", posts.length, "Saved in your library"],
                    ["Scheduled posts", scheduled, "Waiting to publish"],
                    ["Connected accounts", "0", "Connect your channels"],
                    ["Ready to publish", readyPosts.length, "Approved content"],
                  ].map(([label, value, description]) => (
                    <div
                      key={label}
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
                        <h3 className="font-semibold">Recently added content</h3>
                        <p className="mt-1 text-xs text-slate-500">
                          Your latest saved items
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
                        Your library is empty. Add your first piece of content.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {posts.slice(0, 5).map((post) => (
                          <div
                            key={post.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-4"
                          >
                            <div>
                              <p className="text-sm font-medium">{post.title}</p>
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
                              <span className="text-slate-400">{count}</span>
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
                      onClick={() => setShowModal(true)}
                      className="rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold hover:bg-blue-500"
                    >
                      + Add content
                    </button>
                  )}
                </div>

                {activePage === "Social accounts" && (
                  <div className="mt-6 grid gap-4 md:grid-cols-2">
                    {["Facebook Page", "Instagram Business"].map((name) => (
                      <div
                        key={name}
                        className="rounded-xl border border-white/10 bg-white/[0.03] p-5"
                      >
                        <h3 className="font-semibold">{name}</h3>
                        <p className="mt-2 text-sm text-slate-400">
                          Not connected yet
                        </p>
                        <span className="mt-4 inline-block rounded-full bg-amber-500/10 px-3 py-1 text-xs text-amber-400">
                          Setup required
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {activePage === "Publishing history" && (
                  <p className="mt-6 text-sm text-slate-400">
                    Published posts will appear here after publishing is connected.
                  </p>
                )}

                {activePage === "Calendar" && (
                  <p className="mt-6 text-sm text-slate-400">
                    Your publishing calendar will appear here.
                  </p>
                )}

                {(activePage === "Content library" ||
                  activePage === "Publishing queue") && (
                  <div className="mt-6 space-y-3">
                    {loading ? (
                      <p className="text-sm text-slate-400">
                        Loading your content...
                      </p>
                    ) : posts.length === 0 ? (
                      <p className="text-sm text-slate-400">
                        No content found. Click Add content to create your first draft.
                      </p>
                    ) : (
                      posts.map((post) => (
                        <div
                          key={post.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/[0.03] p-4"
                        >
                          <div>
                            <p className="text-sm font-medium">{post.title}</p>
                            <p className="mt-1 text-xs text-slate-500">
                              {post.category} · {post.mediaType} · {post.date}
                            </p>
                          </div>

                          <div className="flex items-center gap-3">
                            <span className="rounded-full bg-white/5 px-3 py-1 text-xs capitalize text-slate-300">
                              {post.status}
                            </span>

                            {post.status === "draft" && (
                              <button
                                onClick={() => deletePost(post.id)}
                                disabled={deletingId === post.id}
                                className="rounded-lg px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                              >
                                {deletingId === post.id
                                  ? "Deleting..."
                                  : "Delete"}
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#111827] p-6 shadow-2xl">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="text-xl font-bold">Add new content</h2>

              <button
                onClick={() => setShowModal(false)}
                className="text-xl text-slate-400 hover:text-white"
              >
                ×
              </button>
            </div>

            <label className="mb-2 block text-sm text-slate-300">
              Content title
            </label>

            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter your post title"
              className="mb-5 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm outline-none focus:border-blue-500"
            />

            <label className="mb-2 block text-sm text-slate-300">
              Category
            </label>

            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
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
              Media type
            </label>

            <select
              value={mediaType}
              onChange={(e) => setMediaType(e.target.value)}
              className="mb-6 w-full rounded-xl border border-white/10 bg-[#080b12] px-4 py-3 text-sm"
            >
              <option value="video">Video</option>
              <option value="image">Image</option>
              <option value="carousel">Carousel</option>
            </select>

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowModal(false)}
                disabled={saving}
                className="rounded-xl border border-white/10 px-4 py-3 text-sm text-slate-300"
              >
                Cancel
              </button>

              <button
                onClick={addPost}
                disabled={!title.trim() || saving}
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