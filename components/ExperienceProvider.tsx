"use client";

import { createContext, startTransition, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { deviceExperience, experienceKey, readExperience, requiredExperience, type Experience } from "@/lib/experience";
import ApiRelayProvider from "./api-relay/ApiRelayProvider";
import LabelRelayProvider from "./labels/LabelRelayProvider";

type Choice = Experience | null;
type State = { mobile: boolean; preference: Choice; choose: (choice: Choice) => void };
const ExperienceContext = createContext<State | null>(null);

export function useExperience() {
  const state = useContext(ExperienceContext);
  if (!state) throw new Error("ExperienceProvider is required.");
  return state;
}

export function DesktopOnly({ children }: { children: ReactNode }) {
  return useExperience().mobile ? null : children;
}

const subscribe = () => () => {};
const acknowledgedKey = experienceKey + "_ack";
const names = { desktop: "Desktop", mobile: "Mobile" };

function initialChoice() {
  const device = deviceExperience(navigator.userAgent, window.matchMedia("(pointer: coarse)").matches, window.innerWidth);
  let preference: Choice = null;
  let acknowledged = false;
  try {
    preference = readExperience(localStorage.getItem(experienceKey));
    acknowledged = sessionStorage.getItem(acknowledgedKey) === preference;
  } catch { /* Private browsers can still switch in memory. */ }
  return { device, preference, acknowledged };
}

type Props = { userId: string | null; children: ReactNode };

export default function ExperienceProvider({ userId, children }: Props) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  if (!userId) return <ApiRelayProvider userId={null}><LabelRelayProvider userId={null}>{children}</LabelRelayProvider></ApiRelayProvider>;
  // Don't arm a keyboard scanner or start a receiver before the device choice is resolved.
  if (!hydrated) return <main className="grid min-h-dvh place-items-center" role="status">Loading TemcoTools…</main>;
  return <DeviceSession key={userId} userId={userId}>{children}</DeviceSession>;
}

function DeviceSession({ userId, children }: Props) {
  const [{ device, preference, acknowledged }, setChoice] = useState(initialChoice);
  const mode = preference ?? device;
  const pathname = usePathname();
  const router = useRouter();
  const required = requiredExperience(pathname);
  const unavailable = required && required !== mode;
  const mismatch = !acknowledged && device !== mode;
  const dialog = useRef<HTMLDialogElement>(null);
  const prompt = !!unavailable || mismatch;
  useEffect(() => {
    if (prompt) dialog.current?.showModal();
  }, [prompt]);

  function choose(next: Choice) {
    const nextMode = next ?? device;
    try {
      if (next) localStorage.setItem(experienceKey, next);
      else localStorage.removeItem(experienceKey);
      if (nextMode !== device) sessionStorage.setItem(acknowledgedKey, nextMode);
      else sessionStorage.removeItem(acknowledgedKey);
    } catch { /* This choice still works in the current tab. */ }
    // A shared tool may have saved scans since its initial server render.
    // Remount the new view with fresh data, keeping the same tool when possible.
    startTransition(() => {
      if (required && nextMode !== required) router.replace("/");
      else if (!prompt && mode !== nextMode && pathname.startsWith("/tools/")) router.refresh();
      setChoice({ device, preference: next, acknowledged: true });
    });
  }

  const target = unavailable ? required : device;
  const mobile = mode === "mobile";
  const relayUser = mobile ? null : userId;
  return <ExperienceContext.Provider value={{ mobile, preference, choose }}>
    {prompt ? <dialog ref={dialog} aria-labelledby="experience-title" onCancel={event => event.preventDefault()}
      className="m-auto w-[min(26rem,92vw)] rounded-2xl border border-base-300 bg-base-100 p-5 text-base-content shadow-xl backdrop:bg-black/50">
      <p className="text-xs font-bold tracking-widest uppercase text-base-content/65">TemcoTools</p>
      <h1 id="experience-title" className="text-xl font-bold mt-2">Switch to {names[target]}?</h1>
      <p className="mt-2 mb-5 text-sm text-base-content/75">{unavailable
        ? "Open this tool in " + names[target] + " or return to your " + names[mode] + " tools."
        : "This device looks like a " + (device === "mobile" ? "handheld" : "desktop") + ". " + names[mode] + " is saved in this browser."}</p>
      <div className="grid gap-2">
        <button type="button" className="btn btn-primary" onClick={() => choose(target)}>Switch to {names[target]}</button>
        <button type="button" className="btn" onClick={() => choose(preference)}>Continue in {names[mode]}</button>
      </div>
    </dialog> :
      <ApiRelayProvider key={mode} userId={relayUser}><LabelRelayProvider userId={relayUser}>
        <div data-experience={mode}>{children}</div>
      </LabelRelayProvider></ApiRelayProvider>}
  </ExperienceContext.Provider>;
}
