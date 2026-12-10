"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

function detectDeviceName(): string {
  if (typeof navigator === "undefined") return "Web browser";
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android device";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "Windows PC";
  return "Web browser";
}

export default function PinLoginForm({ legacyAllowed, returnTo = "/" }: { legacyAllowed: boolean; returnTo?: string }) {
  const [username, setUsername] = useState("");
  const [credential, setCredential] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // The remembered username lives only in browser storage; hydrate after SSR.
  useEffect(() => {
    try {
      const saved = localStorage.getItem("temco_last_username");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Sync browser-only storage after hydration.
      if (saved) setUsername(saved);
    } catch { /* Storage is optional; manual sign-in still works. */ }
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          deviceName: detectDeviceName(),
          ...(legacy ? { method: "legacy", pin: credential } : { password: credential }),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Sign-in failed.");
      try { localStorage.setItem("temco_last_username", username.trim()); } catch { /* Optional preference. */ }
      location.assign(result.redirectTo === "/account/update" ? `/account/update?returnTo=${encodeURIComponent(returnTo)}` : returnTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed. Check your username and password.");
      setCredential("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="space-y-3.5">
        {legacy && (
          <p className="text-xs text-base-content/65">
            Sign in with your old PIN to upgrade your account to a password.
          </p>
        )}
        {error && (
          <p role="alert" className="alert alert-error text-sm py-2.5">
            {error}
          </p>
        )}
        <label className="form-control block">
          <span className="label font-medium text-sm">Username</span>
          <input
            className="input input-bordered w-full"
            autoComplete="username"
            autoCapitalize="none"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            maxLength={80}
            disabled={busy}
          />
        </label>
        <label className="form-control block">
          <span className="label font-medium text-sm">{legacy ? "Old PIN" : "Password"}</span>
          <input
            className="input input-bordered w-full"
            type="password"
            inputMode={legacy ? "numeric" : "text"}
            autoComplete="current-password"
            value={credential}
            onChange={(event) => setCredential(event.target.value)}
            required
            maxLength={legacy ? 6 : 256}
            disabled={busy}
          />
        </label>
        <button className="btn btn-primary w-full mt-1" disabled={busy}>
          {busy ? "Signing in…" : legacy ? "Continue" : "Sign in"}
        </button>
      </form>
      {legacyAllowed && (
        <button
          type="button"
          className="btn btn-ghost btn-xs w-full text-base-content/60"
          disabled={busy}
          onClick={() => {
            setLegacy(!legacy);
            setCredential("");
            setError("");
          }}
        >
          {legacy ? "Back to password login" : "Using an old PIN?"}
        </button>
      )}
      <Link className="link block text-center text-xs text-base-content/60" href="/account/update">
        Have an invite link or setup code?
      </Link>
    </div>
  );
}
