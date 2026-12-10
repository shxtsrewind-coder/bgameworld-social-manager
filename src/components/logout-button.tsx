
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function LogoutButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleLogout() {
    setLoading(true);
    setError("");

    const supabase = createClient();
    const { error } = await supabase.auth.signOut();

    setLoading(false);

    if (error) {
      setError("Could not sign out. Please try again.");
      return;
    }

    router.replace("/login");
    router.refresh();
  }

  return (
    <div>
      <button
        onClick={handleLogout}
        disabled={loading}
        className="rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 transition hover:border-red-500 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-50"
      >
        {loading ? "Signing out..." : "Sign out"}
      </button>

      {error && (
        <p className="mt-2 text-xs text-red-400">{error}</p>
      )}
    </div>
  );
}