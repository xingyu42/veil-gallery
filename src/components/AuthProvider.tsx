"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  } catch {
    // Ignore environments where BroadcastChannel is restricted.
  }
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
      setEmailEnabled(Boolean(data.emailEnabled));
      setRegistrationPaused(Boolean(data.registrationPaused));
      const nextUser = data.authenticated && data.user ? data.user : null;
      setUser(nextUser);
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
      } catch {
        // Ignore close failures.
      }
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
    setAuthModalOpen(false);
    const queued = pendingActionRef.current;
    pendingActionRef.current = null;
    setPendingAction(null);
    notifyAuthTabsChanged();

    if (queued) {
      for (const handler of pendingHandlersRef.current) {
        try {
          await handler(queued, nextUser);
        } catch {
          // Handlers manage their own rollback / error messaging.
        }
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
