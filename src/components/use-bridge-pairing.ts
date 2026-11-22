"use client";

import { useMemo, useSyncExternalStore } from "react";

/*
 * Which imaging-bridge computer this browser talks to. Kept in localStorage
 * (it's about this physical PC, not the user) and shared across tabs.
 */

export const BRIDGE_STORAGE_KEY = "tf.imagingBridge";
export type BridgePairing = { deviceId: number; name: string; port: number };
const EVENT = "tf-bridge-pairing";

function read(): string | null {
  try {
    return localStorage.getItem(BRIDGE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENT, cb);
  };
}

export function useBridgePairing(): BridgePairing | null {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => {
    try {
      const p = raw ? (JSON.parse(raw) as BridgePairing) : null;
      return p && typeof p.deviceId === "number" ? p : null;
    } catch {
      return null;
    }
  }, [raw]);
}

export function saveBridgePairing(p: BridgePairing | null) {
  try {
    if (p) localStorage.setItem(BRIDGE_STORAGE_KEY, JSON.stringify(p));
    else localStorage.removeItem(BRIDGE_STORAGE_KEY);
  } catch {
    /* private mode: pairing just won't persist */
  }
  window.dispatchEvent(new Event(EVENT));
}
