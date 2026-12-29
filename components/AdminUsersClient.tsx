"use client";

import { jobRoleLabel, jobRoles, type JobRole } from "@/lib/job-role";
import Link from "next/link";
import UserDevices from "@/components/admin-UserDevices";
import { useCallback, useEffect, useState } from "react";

type User = {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "manager" | "user";
  jobRole: JobRole;
  isActive: boolean;
  authVersion: number;
  passwordEnrolledAt: string | null;
  legacyDisabledAt: string | null;
  lastLoginAt: string | null;
  _count: { authSessions: number };
};
type Data = { users: User[]; legacyLoginEnabled: boolean };

function JobRoleField({ value, onChange }: { value: JobRole; onChange: (value: JobRole) => void }) {
  return (
    <label>
      <span className="label-text text-xs font-medium">Job role</span>
      <select className="select select-bordered select-sm w-full mt-1" value={value}
        onChange={(event) => onChange(event.target.value as JobRole)}>
        {jobRoles.map((role) => <option key={role} value={role}>{jobRoleLabel(role)}</option>)}
      </select>
      {value === "driver_manager" && <span className="text-xs">Can view confidential case history, manage cases and fill Form 195.</span>}
    </label>
  );
}

export default function AdminUsersClient() {
  const [data, setData] = useState<Data | null>(null);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const [create, setCreate] = useState({
    username: "",
    displayName: "",
    password: "",
    role: "user" as User["role"],
    jobRole: "unassigned" as JobRole,
  });
  const [showCreatePassword, setShowCreatePassword] = useState(false);

  const [edit, setEdit] = useState<User | null>(null);
  const [editPassword, setEditPassword] = useState("");
  const [showEditPassword, setShowEditPassword] = useState(false);

  const [inviteLink, setInviteLink] = useState<{
    username: string;
    url: string;
    expiresAt: string;
  } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/users?search=${encodeURIComponent(search)}`, {
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to load users.");
    setData(result);
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load().catch((error: unknown) =>
        setErrorMessage(error instanceof Error ? error.message : "Unable to load users."),
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [load]);

  async function send(url: string, body: unknown, method = "POST") {
    setBusy(true);
    setMessage("");
    setErrorMessage("");
    try {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "Request failed.");
      }
      await load().catch(() => undefined);
      return result;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Change failed.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateUser(event: React.FormEvent) {
    event.preventDefault();
    const payload = {
      username: create.username.trim(),
      displayName: create.displayName.trim(),
      role: create.role,
      jobRole: create.jobRole,
      ...(create.password.trim() ? { password: create.password } : {}),
    };
    const result = await send("/api/admin/users", payload);
    if (result) {
      const hasPass = Boolean(create.password.trim());
      setMessage(
        hasPass
          ? `Created "${result.username}" — ready to sign in right away with the password you set.`
          : `Created "${result.username}" without a password. Set a password via Edit or copy a 7-day invite link.`,
      );
      setCreate({ username: "", displayName: "", password: "", role: "user", jobRole: "unassigned" });
      setShowCreatePassword(false);
    }
  }

  async function handleSaveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!edit) return;
    const payload: Record<string, unknown> = {
      expectedAuthVersion: edit.authVersion,
      username: edit.username.trim(),
      displayName: edit.displayName.trim(),
      role: edit.role,
      jobRole: edit.jobRole,
      isActive: edit.isActive,
    };
    if (editPassword.trim()) {
      payload.password = editPassword;
    }
    const result = await send(`/api/admin/users/${edit.id}`, payload, "PATCH");
    if (result) {
      setMessage(
        editPassword.trim()
          ? `Updated "${result.username}" and set new password.`
          : `Saved changes to "${result.username}".`,
      );
      setEdit(null);
      setEditPassword("");
      setShowEditPassword(false);
    }
  }

  async function copyInviteLink(user: User) {
    setInviteLink(null);
    const result = await send("/api/admin/account-codes", {
      userId: user.id,
      purpose: user.passwordEnrolledAt ? "reset" : "enroll",
      operationId: crypto.randomUUID(),
      reason: "Admin invite link",
    });
    if (result?.code) {
      const fragment = new URLSearchParams({ username: user.username, code: result.code });
      const url = `${location.origin}/account/update#${fragment}`;
      setInviteLink({ username: user.username, url, expiresAt: result.expiresAt });
      try {
        await navigator.clipboard.writeText(url);
        setMessage(`Copied 7-day invite link for "${user.username}" to clipboard.`);
      } catch {
        setMessage(`Generated 7-day invite link for "${user.username}" below.`);
      }
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Link href="/account/security" className="btn btn-sm btn-outline">
            My password &amp; devices
          </Link>
          <button
            type="button"
            className="btn btn-sm btn-ghost border border-base-300"
            disabled={busy}
            onClick={() => {
              setInviteLink(null);
              void load()
                .then(() => setMessage("User list refreshed."))
                .catch((err: unknown) =>
                  setErrorMessage(err instanceof Error ? err.message : "Refresh failed."),
                );
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      {message && (
        <div role="status" className="alert alert-success text-sm py-2.5">
          <span>{message}</span>
        </div>
      )}
      {errorMessage && (
        <div role="alert" className="alert alert-error text-sm py-2.5">
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Create Account directly with a password */}
      <section className="card bg-base-100 border border-base-300 shadow-xs">
        <div className="card-body gap-3">
          <div>
            <h2 className="card-title text-lg">Create account</h2>
            <p className="text-xs text-base-content/65">
              Access level controls permissions. Choose Warehouse to show today’s progress on the home page or Office to hide it.
            </p>
          </div>
          <form className="grid sm:grid-cols-3 gap-3 items-end" onSubmit={handleCreateUser}>
            <label>
              <span className="label-text text-xs font-medium">Username</span>
              <input
                aria-label="New username"
                className="input input-bordered input-sm w-full mt-1"
                placeholder="e.g. ron"
                autoCapitalize="none"
                required
                maxLength={80}
                value={create.username}
                onChange={(e) => setCreate({ ...create, username: e.target.value })}
              />
            </label>
            <label>
              <span className="label-text text-xs font-medium">Display name</span>
              <input
                aria-label="New display name"
                className="input input-bordered input-sm w-full mt-1"
                placeholder="e.g. Ron"
                required
                maxLength={100}
                value={create.displayName}
                onChange={(e) => setCreate({ ...create, displayName: e.target.value })}
              />
            </label>
            <label>
              <span className="label-text text-xs font-medium">Password (6+ chars)</span>
              <div className="join w-full mt-1">
                <input
                  aria-label="New password"
                  type={showCreatePassword ? "text" : "password"}
                  className="input input-bordered input-sm join-item w-full"
                  placeholder="Initial password"
                  autoComplete="new-password"
                  minLength={6}
                  maxLength={256}
                  required
                  value={create.password}
                  onChange={(e) => setCreate({ ...create, password: e.target.value })}
                />
                <button
                  type="button"
                  onClick={() => setShowCreatePassword((v) => !v)}
                  className="btn btn-sm btn-ghost border border-base-300 join-item px-2 text-xs"
                  title={showCreatePassword ? "Hide password" : "Show password"}
                >
                  {showCreatePassword ? "Hide" : "Show"}
                </button>
              </div>
            </label>
            <label>
              <span className="label-text text-xs font-medium">Access level</span>
              <select
                aria-label="New account access level"
                className="select select-bordered select-sm w-full mt-1"
                value={create.role}
                onChange={(e) =>
                  setCreate({ ...create, role: e.target.value as User["role"] })
                }
              >
                <option value="user">user</option>
                <option value="manager">manager</option>
                <option value="admin">admin</option>
              </select>
            </label>
            <JobRoleField value={create.jobRole} onChange={(jobRole) => setCreate({ ...create, jobRole })} />
            <div>
              <button className="btn btn-primary btn-sm w-full" disabled={busy}>
                Create account
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* Edit / Reset Password Panel */}
      {edit && (
        <section className="card bg-base-100 border-2 border-primary/40 shadow-sm">
          <form className="card-body gap-3" onSubmit={handleSaveEdit}>
            <div className="flex items-center justify-between">
              <h2 className="card-title text-lg">Edit account · {edit.displayName}</h2>
              <button
                type="button"
                onClick={() => {
                  setEdit(null);
                  setEditPassword("");
                }}
                className="btn btn-xs btn-circle btn-ghost"
              >
                ✕
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <label>
                <span className="label-text text-xs font-medium">Username</span>
                <input
                  className="input input-bordered input-sm w-full mt-1"
                  value={edit.username}
                  onChange={(e) => setEdit({ ...edit, username: e.target.value })}
                  maxLength={80}
                  required
                />
              </label>
              <label>
                <span className="label-text text-xs font-medium">Display name</span>
                <input
                  className="input input-bordered input-sm w-full mt-1"
                  value={edit.displayName}
                  onChange={(e) => setEdit({ ...edit, displayName: e.target.value })}
                  maxLength={100}
                  required
                />
              </label>
              <label>
                <span className="label-text text-xs font-medium">Access level</span>
                <select
                  className="select select-bordered select-sm w-full mt-1"
                  value={edit.role}
                  onChange={(e) => setEdit({ ...edit, role: e.target.value as User["role"] })}
                >
                  <option value="user">user</option>
                  <option value="manager">manager</option>
                  <option value="admin">admin</option>
                </select>
              </label>
              <JobRoleField value={edit.jobRole} onChange={(jobRole) => setEdit({ ...edit, jobRole })} />
              <label className="sm:col-span-2">
                <span className="label-text text-xs font-medium">
                  Set / Reset Password (leave blank to keep current)
                </span>
                <div className="join w-full mt-1">
                  <input
                    type={showEditPassword ? "text" : "password"}
                    className="input input-bordered input-sm join-item w-full"
                    placeholder="New password (6+ chars)"
                    autoComplete="new-password"
                    minLength={editPassword.trim() ? 6 : undefined}
                    maxLength={256}
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowEditPassword((v) => !v)}
                    className="btn btn-sm btn-ghost border border-base-300 join-item px-2 text-xs"
                  >
                    {showEditPassword ? "Hide" : "Show"}
                  </button>
                </div>
              </label>
            </div>

            <label className="flex items-center gap-2.5 text-sm cursor-pointer">
              <input
                className="checkbox checkbox-sm"
                type="checkbox"
                checked={edit.isActive}
                onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })}
              />
              <span>Active account</span>
            </label>

            <UserDevices
              key={edit.id}
              userId={edit.id}
              onChange={() => {
                void load().catch((err: unknown) =>
                  setErrorMessage(err instanceof Error ? err.message : "Refresh failed."),
                );
              }}
            />

            <div className="flex flex-wrap gap-2 pt-2">
              <button className="btn btn-primary btn-sm" disabled={busy}>
                {editPassword.trim() ? "Save & Set Password" : "Save changes"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setEdit(null);
                  setEditPassword("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Optional 7-day Invite Link Display */}
      {inviteLink && (
        <section className="card bg-base-100 border border-info shadow-xs">
          <div className="card-body gap-2.5 py-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold text-sm">
                7-Day Invite Link for {inviteLink.username}
              </h2>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={() => setInviteLink(null)}
              >
                ✕
              </button>
            </div>
            <p className="text-xs break-all font-mono bg-base-200 p-2 rounded-lg select-all">
              {inviteLink.url}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-base-content/65">
                Valid until {new Date(inviteLink.expiresAt).toLocaleString()}.
              </span>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(inviteLink.url);
                    setMessage("Invite link copied to clipboard.");
                  } catch {
                    setErrorMessage("Clipboard unavailable — select and copy the link above.");
                  }
                }}
              >
                Copy link
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Users Table */}
      <section className="card bg-base-100 border border-base-300 shadow-xs">
        <div className="card-body gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="card-title text-lg">Users ({data?.users.length ?? 0})</h2>
            <input
              className="input input-bordered input-sm w-full sm:w-64"
              placeholder="Search username or name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              maxLength={80}
            />
          </div>

          <div className="overflow-x-auto">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Access level</th>
                  <th>Job role</th>
                  <th>Status</th>
                  <th>Devices</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data?.users.map((user) => (
                  <tr key={user.id}>
                    <td>
                      <div className="font-semibold">{user.displayName}</div>
                      <div className="text-xs text-base-content/60 font-mono">{user.username}</div>
                    </td>
                    <td>
                      <span className="badge badge-sm badge-ghost">{user.role}</span>{" "}
                      {!user.isActive && (
                        <span className="badge badge-sm badge-error badge-outline">inactive</span>
                      )}
                    </td>
                    <td>{jobRoleLabel(user.jobRole)}</td>
                    <td className="text-xs">
                      {user.passwordEnrolledAt ? (
                        <span className="text-success font-medium">Password set</span>
                      ) : (
                        <span className="text-warning font-medium">Needs password</span>
                      )}
                    </td>
                    <td className="text-xs tabular-nums">{user._count.authSessions}</td>
                    <td>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className="btn btn-xs btn-primary btn-outline"
                          disabled={busy}
                          onClick={() => {
                            setEdit(user);
                            setEditPassword("");
                            setShowEditPassword(false);
                          }}
                        >
                          Edit / Set Password
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost border border-base-300"
                          disabled={busy || !user.isActive}
                          onClick={() => void copyInviteLink(user)}
                          title="Generate & copy a 7-day link so they can pick their own password"
                        >
                          Copy 7d Invite
                        </button>
                        {user._count.authSessions > 0 && (
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost text-base-content/70"
                            disabled={busy}
                            onClick={() =>
                              void send(
                                `/api/admin/users/${user.id}`,
                                { expectedAuthVersion: user.authVersion, revokeSessions: true },
                                "PATCH",
                              ).then((res) => {
                                if (res) setMessage(`Signed out devices for "${user.username}".`);
                              })
                            }
                          >
                            Sign out
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Legacy PIN Migration Switch tucked away cleanly */}
      <details className="collapse collapse-arrow bg-base-100 border border-base-300">
        <summary className="collapse-title text-sm font-medium text-base-content/75">
          Legacy PIN migration settings
        </summary>
        <div className="collapse-content space-y-2 text-sm">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              className="toggle toggle-sm toggle-primary"
              type="checkbox"
              checked={data?.legacyLoginEnabled || false}
              disabled={!data || busy}
              onChange={(e) =>
                void send("/api/admin/auth-policy", { legacyLoginEnabled: e.target.checked })
              }
            />
            <span>Allow old PIN accounts to open the password update screen</span>
          </label>
        </div>
      </details>
    </div>
  );
}
