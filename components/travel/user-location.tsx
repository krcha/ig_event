"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/i18n/client";
import { travelText } from "@/lib/travel/copy";
import { isCoordinates, type Coordinates } from "@/lib/travel/location";

type Position = Coordinates & { accuracy: number; timestamp: number };
type LocationState = {
  position: Position | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
};
const initialState: LocationState = { position: null, status: "idle", error: null };
const LocationContext = createContext<LocationState & { requestLocation: () => void }>({ ...initialState, requestLocation() {} });
const permissionPreferenceKey = "eventzeka.location-permission.v1";
const freshFixMs = 60_000;

function rememberPermission(value: "granted" | "denied") {
  try { localStorage.setItem(permissionPreferenceKey, value); } catch {}
}

function rememberedPermission() {
  try { return localStorage.getItem(permissionPreferenceKey); } catch { return null; }
}

export function UserLocationProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const currentLocale = useRef(locale);
  currentLocale.current = locale;
  const [state, setState] = useState<LocationState>(initialState);
  const watch = useRef<number | null>(null);
  const expiration = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef(0);
  const resume = useRef(false);
  const stop = useCallback(() => {
    if (expiration.current !== null) clearTimeout(expiration.current);
    expiration.current = null;
    if (watch.current !== null) navigator.geolocation?.clearWatch(watch.current);
    watch.current = null;
  }, []);
  const requestLocation = useCallback(function requestFreshLocation() {
    stop();
    const id = ++request.current;
    resume.current = true;
    if (!navigator.geolocation || !window.isSecureContext) {
      resume.current = false;
      setState({ position: null, status: "error", error: travelText(currentLocale.current, "unavailable") });
      return;
    }
    if (document.hidden) return;
    setState({ position: null, status: "loading", error: null });
    let grantRecorded = false;
    let latestTimestamp = -Infinity;
    watch.current = navigator.geolocation.watchPosition((fix) => {
      if (id !== request.current || document.hidden || fix.timestamp < latestTimestamp) return;
      const age = Date.now() - fix.timestamp;
      if (!isCoordinates(fix.coords) || !Number.isFinite(age) || age < -1000 || age >= freshFixMs) {
        if (!grantRecorded) setState({ position: null, status: "error", error: travelText(currentLocale.current, "timeout") });
        return;
      }
      latestTimestamp = fix.timestamp;
      if (expiration.current !== null) clearTimeout(expiration.current);
      expiration.current = setTimeout(() => {
        if (id === request.current && !document.hidden) requestFreshLocation();
      }, freshFixMs - age);
      if (!grantRecorded) { rememberPermission("granted"); grantRecorded = true; }
      setState({
        position: { latitude: fix.coords.latitude, longitude: fix.coords.longitude, accuracy: fix.coords.accuracy, timestamp: fix.timestamp },
        status: "ready", error: null,
      });
    }, (error) => {
      if (id !== request.current) return;
      request.current++;
      stop();
      if (error.code === 1) { resume.current = false; rememberPermission("denied"); }
      setState({ position: null, status: "error", error: travelText(currentLocale.current, error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable") });
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 });
  }, [stop]);
  useEffect(() => {
    let disposed = false;
    let permission: PermissionStatus | undefined;
    let initialRequest = request.current;
    function invalidate() { request.current++; stop(); }
    function blocked() {
      resume.current = false;
      invalidate();
      rememberPermission("denied");
      setState({ position: null, status: "error", error: travelText(currentLocale.current, "denied") });
    }
    function permissionChanged() {
      if (disposed || !permission) return;
      if (permission.state === "denied") blocked();
      else if (permission.state === "granted") {
        rememberPermission("granted");
        resume.current = true;
        if (!document.hidden && watch.current === null) requestLocation();
      } else { resume.current = false; invalidate(); setState(initialState); }
    }
    async function start() {
      try { permission = await navigator.permissions?.query({ name: "geolocation" }); } catch {}
      if (disposed) return;
      permission?.addEventListener("change", permissionChanged);
      if (permission?.state === "denied") { blocked(); return; }
      if (permission?.state !== "granted" && rememberedPermission() === "denied") { blocked(); return; }
      if (initialRequest === request.current) requestLocation();
    }
    void start();
    function visibilityChanged() {
      if (document.hidden) {
        if (request.current === initialRequest) initialRequest++;
        invalidate();
        setState(initialState);
      } else if (resume.current && watch.current === null) requestLocation();
    }
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      disposed = true;
      invalidate();
      permission?.removeEventListener("change", permissionChanged);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [requestLocation, stop]);
  return <LocationContext.Provider value={{ ...state, requestLocation }}>{children}</LocationContext.Provider>;
}

export function useUserLocation() { return useContext(LocationContext); }
