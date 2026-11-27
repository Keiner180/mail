"use client";

import { useEffect, useRef, useState, useCallback } from "react";

interface SessionGuardProps {
  children?: React.ReactNode;
}

const LOGOUT_STORAGE_KEY = "jabvox_logout_at";

export default function SessionGuard({ children }: SessionGuardProps) {
  const [blocked, setBlocked] = useState(false);
  const lastCheckRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);

  const redirectToLogin = useCallback((reason: string) => {
    setBlocked(true);
    window.location.replace(`/auth/login?reason=${encodeURIComponent(reason)}`);
  }, []);

  const verifySession = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastCheckRef.current < 3000) {
        return;
      }
      if (inFlightRef.current) return;

      inFlightRef.current = true;
      lastCheckRef.current = now;

      try {
        const res = await fetch("/api/auth/me", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
        });

        if (res.status === 401 || res.status === 403) {
          redirectToLogin("session_ended");
        }
      } catch {
        // Network failures shouldn't falsely log out an active session
      } finally {
        inFlightRef.current = false;
      }
    },
    [redirectToLogin]
  );

  useEffect(() => {
    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        verifySession(true);
      }
    };

    const handlePopState = () => {
      verifySession(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        verifySession(false);
      }
    };

    const handleFocus = () => {
      verifySession(false);
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === LOGOUT_STORAGE_KEY && e.newValue) {
        redirectToLogin("logged_out");
      }
    };

    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("popstate", handlePopState);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("storage", handleStorage);

    return () => {
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("storage", handleStorage);
    };
  }, [verifySession, redirectToLogin]);

  return (
    <>
      {blocked && (
        <div className="fixed inset-0 z-[9999] bg-white flex flex-col items-center justify-center p-6 text-center">
          <div className="w-8 h-8 border-2 border-[#15605A] border-t-transparent rounded-full animate-spin mb-3" />
          <p className="text-sm font-semibold text-gray-800">
            Validando sesión segura...
          </p>
        </div>
      )}
      {children}
    </>
  );
}
