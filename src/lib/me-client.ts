import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type AuthUser,
  type MeBookmarksResponse,
  type MeHistoryResponse,
  type MeLikeMutationResponse,
  type MeLikesResponse,
} from "./account-types";
import { safeAccountErrorCopy } from "./interactions-client";

export type MeFetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export interface MeClientCallOptions {
  fetchImpl?: MeFetchImpl;
  signal?: AbortSignal;
}

export type MeActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; unauthorized: boolean; error: string };

export type MeCollectionKind = "bookmarks" | "likes" | "history";

export type MeCollectionResponse<K extends MeCollectionKind> = K extends "history"
  ? MeHistoryResponse
  : K extends "likes"
    ? MeLikesResponse
    : MeBookmarksResponse;

const COLLECTION_ENDPOINTS: Record<MeCollectionKind, string> = {
  bookmarks: "/api/me/bookmarks",
  likes: "/api/me/likes",
  history: "/api/me/history",
};

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

async function parseJsonPayload(
  res: Response
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await res.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export async function sendMeRequest<T>(
  url: string,
  init: RequestInit,
  options: MeClientCallOptions = {}
): Promise<MeActionResult<T>> {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  try {
    const res = await fetchImpl(url, {
      credentials: "same-origin",
      ...init,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    const data = await parseJsonPayload(res);

    if (res.status === 401) {
      return {
        ok: false,
        unauthorized: true,
        error: safeAccountErrorCopy(data?.error ?? "请先登录"),
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        unauthorized: false,
        error: safeAccountErrorCopy(data?.error),
      };
    }

    return {
      ok: true,
      data: (data ?? {}) as T,
    };
  } catch {
    return {
      ok: false,
      unauthorized: false,
      error: ACCOUNT_UNAVAILABLE_MESSAGE,
    };
  }
}

export function fetchMeCollectionPage<K extends MeCollectionKind>(
  kind: K,
  limit: number,
  offset: number,
  options?: MeClientCallOptions
): Promise<MeActionResult<MeCollectionResponse<K>>> {
  const base = COLLECTION_ENDPOINTS[kind];
  return sendMeRequest<MeCollectionResponse<K>>(
    `${base}?limit=${limit}&offset=${offset}`,
    {
      method: "GET",
      cache: "no-store",
    },
    options
  );
}

export function unlikeMeGallery(
  galleryId: number,
  options?: MeClientCallOptions
): Promise<MeActionResult<MeLikeMutationResponse>> {
  return sendMeRequest<MeLikeMutationResponse>(
    `/api/me/likes/${galleryId}`,
    { method: "DELETE" },
    options
  );
}

export function updateHistoryPaused(
  historyPaused: boolean,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ user: AuthUser }>> {
  return sendMeRequest<{ user: AuthUser }>(
    "/api/me/settings",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ historyPaused }),
    },
    options
  );
}

export function removeMeHistoryItem(
  galleryId: number,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  return sendMeRequest<{ ok: boolean }>(
    `/api/me/history/${galleryId}`,
    { method: "DELETE" },
    options
  );
}

export function clearMeHistory(
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  return sendMeRequest<{ ok: boolean }>(
    "/api/me/history",
    { method: "DELETE" },
    options
  );
}

export function requestBindEmailCode(
  email: string,
  currentPassword?: string,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  const payload: Record<string, string> = { email };
  if (typeof currentPassword === "string" && currentPassword.length > 0) {
    payload.currentPassword = currentPassword;
  }
  return sendMeRequest<{ ok: boolean }>(
    "/api/me/email/request-code",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    options
  );
}

export function verifyBindEmailCode(
  email: string,
  code: string,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ user: AuthUser }>> {
  return sendMeRequest<{ user: AuthUser }>(
    "/api/me/email/verify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code }),
    },
    options
  );
}

export function unbindMeEmail(
  currentPassword: string,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ user: AuthUser }>> {
  return sendMeRequest<{ user: AuthUser }>(
    "/api/me/email",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword }),
    },
    options
  );
}

export function changeMePassword(
  currentPassword: string,
  newPassword: string,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  return sendMeRequest<{ ok: boolean }>(
    "/api/me/password",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    },
    options
  );
}

export function logoutAllMeSessions(
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  return sendMeRequest<{ ok: boolean }>(
    "/api/auth/logout-all",
    { method: "POST" },
    options
  );
}

export function deleteMeAccount(
  currentPassword: string,
  options?: MeClientCallOptions
): Promise<MeActionResult<{ ok: boolean }>> {
  return sendMeRequest<{ ok: boolean }>(
    "/api/me/account",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword }),
    },
    options
  );
}
