"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AuthMeResponse,
  AuthUser,
  PendingInteractionAction,
} from "@/lib/account-types";
import AuthModal from "./AuthModal";

export type AuthModalTab = "login" | "register";

export type PendingActionHandler = (
  action: PendingInteractionAction,
  user: AuthUser
) => Promise<void> | void;

export interface AuthContextValue {
  user: AuthUser | null;
  authenticated: boolean;
  loading: boolean;
  emailEnabled: boolean;
  registrationPaused: boolean;
  authModalOpen: boolean;
  authModalTab: AuthModalTab;
  pendingAction: PendingInteractionAction | null;
  openAuthModal: (
    tab?: AuthModalTab,
    pending?: PendingInteractionAction | null
  ) => void;
  closeAuthModal: () => void;
  setAuthModalTab: (tab: AuthModalTab) => void;
  refreshSession: () => Promise<AuthUser | null>;
  setAuthenticatedUser: (user: AuthUser | null) => void;
  logout: () => Promise<boolean>;
  registerPendingActionHandler: (handler: PendingActionHandler) => () => void;
  completeAuthSuccess: (user: AuthUser) => Promise<void>;
}

const AUTH_SYNC_CHANNEL = "veil-auth-sync";
const AUTH_HINT_STORAGE_KEY = "veil-auth-hint";
const AUTH_SNAPSHOT_STORAGE_KEY = "veil-auth-snapshot";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface AuthUiSnapshot {
  user: AuthUser;
  emailEnabled: boolean;
  registrationPaused: boolean;
}

function readAuthSnapshot(): AuthUiSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    if (localStorage.getItem(AUTH_HINT_STORAGE_KEY) !== "1") return null;
    const raw = localStorage.getItem(AUTH_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthUiSnapshot> | null;
    const u = parsed?.user;
    if (
      !u ||
      typeof u !== "object" ||
      typeof u.id !== "number" ||
      !Number.isSafeInteger(u.id) ||
      u.id <= 0 ||
      typeof u.username !== "string" ||
      !u.username
    ) {
      return null;
    }
    return {
      user: {
        id: u.id,
        username: u.username,
        role: u.role === "admin" ? "admin" : "member",
        mustChangePassword: Boolean(u.mustChangePassword),
        hasEmail: Boolean(u.hasEmail),
        emailMasked: typeof u.emailMasked === "string" ? u.emailMasked : null,
        historyPaused: Boolean(u.historyPaused),
        createdAt: typeof u.createdAt === "string" ? u.createdAt : "",
      },
      emailEnabled: Boolean(parsed?.emailEnabled),
      registrationPaused: Boolean(parsed?.registrationPaused),
    };
  } catch {
    return null;
  }
}

function persistAuthSnapshot(
  nextUser: AuthUser | null,
  flags?: { emailEnabled?: boolean; registrationPaused?: boolean }
): void {
  if (typeof window === "undefined") return;
  try {
    if (!nextUser) {
      localStorage.removeItem(AUTH_HINT_STORAGE_KEY);
      localStorage.removeItem(AUTH_SNAPSHOT_STORAGE_KEY);
      document.documentElement.removeAttribute("data-auth-hint");
      return;
    }
    const existing = readAuthSnapshot();
    const snapshot: AuthUiSnapshot = {
      user: nextUser,
      emailEnabled: flags?.emailEnabled ?? existing?.emailEnabled ?? false,
      registrationPaused:
        flags?.registrationPaused ?? existing?.registrationPaused ?? false,
    };
    localStorage.setItem(AUTH_HINT_STORAGE_KEY, "1");
    localStorage.setItem(AUTH_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    document.documentElement.setAttribute("data-auth-hint", "1");
  } catch {}
}

export const AuthContext = createContext<AuthContextValue | null>(null);

const VISITOR_FALLBACK: AuthContextValue = {
  user: null,
  authenticated: false,
  loading: false,
  emailEnabled: false,
  registrationPaused: false,
  authModalOpen: false,
  authModalTab: "login",
  pendingAction: null,
  openAuthModal: () => {},
  closeAuthModal: () => {},
  setAuthModalTab: () => {},
  refreshSession: async () => null,
  setAuthenticatedUser: () => {},
  logout: async () => false,
  registerPendingActionHandler: () => () => {},
  completeAuthSuccess: async () => {},
};

function notifyAuthTabsChanged() {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    channel.postMessage({ type: "auth-changed" });
    channel.close();
  } catch {}
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [registrationPaused, setRegistrationPaused] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalTab, setAuthModalTab] = useState<AuthModalTab>("login");
  const [pendingAction, setPendingAction] =
    useState<PendingInteractionAction | null>(null);

  const pendingActionRef = useRef<PendingInteractionAction | null>(null);
  const pendingHandlersRef = useRef(new Set<PendingActionHandler>());

  useIsomorphicLayoutEffect(() => {
    const cached = readAuthSnapshot();
    if (!cached) return;
    setUser(cached.user);
    setEmailEnabled(cached.emailEnabled);
    setRegistrationPaused(cached.registrationPaused);
  }, []);

  const refreshSession = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const res = await fetch("/api/auth/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as Partial<AuthMeResponse>;
      const nextEmailEnabled = Boolean(data.emailEnabled);
      const nextRegistrationPaused = Boolean(data.registrationPaused);
      setEmailEnabled(nextEmailEnabled);
      setRegistrationPaused(nextRegistrationPaused);
      const nextUser = data.authenticated && data.user ? data.user : null;
      setUser(nextUser);
      persistAuthSnapshot(nextUser, {
        emailEnabled: nextEmailEnabled,
        registrationPaused: nextRegistrationPaused,
      });
      return nextUser;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
      channel.onmessage = () => {
        void refreshSession();
      };
    } catch {
      return;
    }
    return () => {
      try {
        channel?.close();
      } catch {}
    };
  }, [refreshSession]);

  const openAuthModal = useCallback(
    (tab: AuthModalTab = "login", pending: PendingInteractionAction | null = null) => {
      setAuthModalTab(tab);
      pendingActionRef.current = pending;
      setPendingAction(pending);
      setAuthModalOpen(true);
    },
    []
  );

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
    pendingActionRef.current = null;
    setPendingAction(null);
  }, []);

  const setAuthenticatedUser = useCallback((nextUser: AuthUser | null) => {
    setUser(nextUser);
    persistAuthSnapshot(nextUser);
    notifyAuthTabsChanged();
  }, []);

  const logout = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) {
        return false;
      }
      setUser(null);
      persistAuthSnapshot(null);
      notifyAuthTabsChanged();
      return true;
    } catch {
      return false;
    }
  }, []);

  const registerPendingActionHandler = useCallback(
    (handler: PendingActionHandler) => {
      pendingHandlersRef.current.add(handler);
      return () => {
        pendingHandlersRef.current.delete(handler);
      };
    },
    []
  );

  const completeAuthSuccess = useCallback(async (nextUser: AuthUser) => {
    setUser(nextUser);
    persistAuthSnapshot(nextUser);
    setAuthModalOpen(false);
    const queued = pendingActionRef.current;
    pendingActionRef.current = null;
    setPendingAction(null);
    notifyAuthTabsChanged();

    if (queued) {
      for (const handler of pendingHandlersRef.current) {
        try {
          await handler(queued, nextUser);
        } catch {}
      }
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      authenticated: user !== null,
      loading,
      emailEnabled,
      registrationPaused,
      authModalOpen,
      authModalTab,
      pendingAction,
      openAuthModal,
      closeAuthModal,
      setAuthModalTab,
      refreshSession,
      setAuthenticatedUser,
      logout,
      registerPendingActionHandler,
      completeAuthSuccess,
    }),
    [
      user,
      loading,
      emailEnabled,
      registrationPaused,
      authModalOpen,
      authModalTab,
      pendingAction,
      openAuthModal,
      closeAuthModal,
      refreshSession,
      setAuthenticatedUser,
      logout,
      registerPendingActionHandler,
      completeAuthSuccess,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <AuthModal />
    </AuthContext.Provider>
  );
}

/**
 * Access Member auth state and modal actions.
 * Returns safe Visitor defaults when rendered outside `AuthProvider` (e.g. SSR/isolated tests).
 */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  return ctx ?? VISITOR_FALLBACK;
}
