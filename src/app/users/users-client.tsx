"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type WorkspaceUser = {
  id: string;
  email: string;
  role: "owner" | "admin" | "editor" | "revoked";
  createdAt: string;
  lastSignInAt: string | null;
  emailConfirmed: boolean;
};

export default function UsersClient() {
  const [users, setUsers] = useState<WorkspaceUser[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "editor">("editor");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/users/invite", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load workspace users.");
      setUsers(result.users ?? []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load workspace users.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const task = Promise.resolve().then(() => loadUsers());
    void task;
  }, [loadUsers]);

  async function changeRole(userId: string, nextRole: "admin" | "editor") {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/users/invite", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role: nextRole }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update role.");
      setMessage(result.message || "Role updated.");
      await loadUsers();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not update role.");
    }
  }

  async function restoreAccess(member: WorkspaceUser, restoreRole: "admin" | "editor") {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/users/invite", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.id, role: restoreRole }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not restore access.");
      setMessage(result.message || "Workspace access restored.");
      await loadUsers();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not restore access.");
    }
  }

  async function revokeAccess(member: WorkspaceUser) {
    if (!window.confirm(`Revoke workspace access for ${member.email}?`)) return;
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/users/invite", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not revoke access.");
      setMessage(result.message || "Access revoked.");
      await loadUsers();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Could not revoke access.");
    }
  }

  async function inviteUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/users/invite", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send invitation.");
      setMessage(result.message || "Invitation sent.");
      setEmail("");
      await loadUsers();
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Could not send invitation.");
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-950 px-5 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-[0.25em] text-blue-400">BGAMEWORLD</p>
            <h1 className="mt-2 text-3xl font-bold">User management</h1>
            <p className="mt-2 text-sm text-slate-400">Invite people to your workspace and review their access.</p>
          </div>
          <Link href="/" className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">Back to dashboard</Link>
        </div>

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="text-lg font-semibold">Invite a team member</h2>
          <p className="mt-1 text-sm text-slate-400">Invited users receive an email and are assigned the selected role.</p>
          <form onSubmit={inviteUser} className="mt-5 grid gap-3 sm:grid-cols-[1fr_180px_auto]">
            <input
              type="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="teammate@example.com"
              className="min-w-0 rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm outline-none focus:border-blue-500"
            />
            <select value={role} onChange={(event) => setRole(event.target.value as "admin" | "editor")} className="rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm">
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
            </select>
            <button type="submit" disabled={sending || !email.trim()} className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
              {sending ? "Sending..." : "Send invitation"}
            </button>
          </form>
          {error && <p role="alert" className="mt-4 rounded-lg border border-red-900 bg-red-950/50 p-3 text-sm text-red-300">{error}</p>}
          {message && <p role="status" className="mt-4 rounded-lg border border-emerald-900 bg-emerald-950/40 p-3 text-sm text-emerald-300">{message}</p>}
        </section>

        <section className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Workspace members</h2>
              <p className="mt-1 text-sm text-slate-400">Accounts with an assigned workspace role.</p>
            </div>
            <button onClick={loadUsers} disabled={loading} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50">{loading ? "Refreshing..." : "Refresh"}</button>
          </div>
          {loading ? (
            <p className="mt-6 text-sm text-slate-400">Loading members...</p>
          ) : users.length === 0 ? (
            <p className="mt-6 text-sm text-slate-400">No workspace members found.</p>
          ) : (
            <div className="mt-5 divide-y divide-slate-800">
              {users.map((member) => (
                <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{member.email || "Email unavailable"}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Joined {new Date(member.createdAt).toLocaleDateString("en-NG")} · {member.emailConfirmed ? "Email confirmed" : "Invitation pending"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {member.lastSignInAt ? `Last sign-in ${new Date(member.lastSignInAt).toLocaleString("en-NG")}` : "Has not signed in"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {member.role !== "revoked" ? (
                      <>
                        <span className={`rounded-full px-3 py-1 text-xs font-medium capitalize ${member.role === "owner" ? "bg-amber-500/10 text-amber-300" : member.role === "admin" ? "bg-blue-500/10 text-blue-300" : "bg-slate-700 text-slate-300"}`}>{member.role}</span>
                        {member.role !== "owner" && (
                          <>
                            <select
                              aria-label={`Change role for ${member.email}`}
                              value={member.role}
                              onChange={(event) => void changeRole(member.id, event.target.value as "admin" | "editor")}
                              className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-xs"
                            >
                              <option value="editor">Editor</option>
                              <option value="admin">Admin</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => void revokeAccess(member)}
                              className="rounded-lg border border-red-900 px-3 py-2 text-xs text-red-300 hover:bg-red-950/50"
                            >
                              Revoke access
                            </button>
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="rounded-full bg-red-500/10 px-3 py-1 text-xs font-medium text-red-300">Access revoked</span>
                        <select
                          id={`restore-role-${member.id}`}
                          aria-label={`Role to restore for ${member.email}`}
                          defaultValue="editor"
                          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-xs"
                        >
                          <option value="editor">Restore as Editor</option>
                          <option value="admin">Restore as Admin</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            const select = document.getElementById(`restore-role-${member.id}`) as HTMLSelectElement | null;
                            if (select) void restoreAccess(member, select.value as "admin" | "editor");
                          }}
                          className="rounded-lg border border-emerald-900 px-3 py-2 text-xs text-emerald-300 hover:bg-emerald-950/50"
                        >
                          Restore access
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
