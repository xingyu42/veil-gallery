/**
 * Pure client-safe account types, validation rules, and user-facing copy.
 * Must NEVER import Node builtins or server-only modules.
 */

import type { GalleryListItem } from "./types";

export type UserRole = "member" | "admin";

export interface AuthUser {
  id: number;
  username: string;
  role: UserRole;
  mustChangePassword: boolean;
  hasEmail: boolean;
  emailMasked: string | null;
  historyPaused: boolean;
  createdAt: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  emailEnabled: boolean;
  registrationPaused?: boolean;
  user: AuthUser | null;
}

export interface PendingInteractionAction {
  type: "bookmark" | "like";
  galleryId: number;
}

export interface MeBookmarksResponse {
  items: GalleryListItem[];
  total: number;
  has_next: boolean;
  next_offset: number;
}

export type MeLikesResponse = MeBookmarksResponse;

export interface MeLikeMutationResponse {
  galleryId: number;
  liked: boolean;
  likeCount: number;
}

export type MeHistoryItem = GalleryListItem & {
  viewed_at: string;
};

export interface MeHistoryResponse {
  items: MeHistoryItem[];
  total: number;
  has_next: boolean;
  next_offset: number;
  paused: boolean;
}

export type MeTab = "bookmarks" | "likes" | "history" | "settings";

export const ME_TABS: readonly MeTab[] = [
  "bookmarks",
  "likes",
  "history",
  "settings",
] as const;

const ME_TAB_SET = new Set<string>(ME_TABS);

function normalizeEnumParam<T extends string>(
  raw: string | string[] | null | undefined,
  allowed: ReadonlySet<string>,
  fallback: T
): T {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") return fallback;
  const normalized = first.trim().toLowerCase();
  return allowed.has(normalized) ? (normalized as T) : fallback;
}

/**
 * Normalize an arbitrary `?tab=` query value to one of the four `/me` tabs,
 * defaulting safely to `"bookmarks"`.
 */
export function normalizeMeTab(
  raw: string | string[] | null | undefined
): MeTab {
  return normalizeEnumParam(raw, ME_TAB_SET, "bookmarks");
}

export type AdminTab = "overview" | "members" | "catalog" | "audit";

export const ADMIN_TABS: readonly AdminTab[] = [
  "overview",
  "members",
  "catalog",
  "audit",
] as const;

const ADMIN_TAB_SET = new Set<string>(ADMIN_TABS);

/**
 * Normalize an arbitrary `?tab=` query value to one of the four `/admin` tabs,
 * defaulting safely to `"overview"`.
 */
export function normalizeAdminTab(
  raw: string | string[] | null | undefined
): AdminTab {
  return normalizeEnumParam(raw, ADMIN_TAB_SET, "overview");
}

export interface AdminServiceProbe {
  ok: boolean;
  configured: boolean;
  latencyMs: number | null;
  error?: string;
}

export interface AdminSyncStateItem {
  key: string;
  updatedAt: string;
  summary: Record<string, unknown>;
}

export interface AdminActivityPoint {
  date: string;
  users: number;
  bookmarks: number;
  likes: number;
  views: number;
}

export interface AdminCategoryShare {
  category: string;
  count: number;
}

export interface AdminCatalogBreakdown {
  displayableEnriched: number;
  displayableUnenriched: number;
  hidden: number;
}

export interface AdminOverviewCharts {
  activitySeries: AdminActivityPoint[];
  topCategories: AdminCategoryShare[];
  catalogBreakdown: AdminCatalogBreakdown;
}

export interface AdminOverviewResponse {
  checkedAt: string;
  services: {
    db: AdminServiceProbe;
    redis: AdminServiceProbe;
    emailEnabled: boolean;
    registrationPaused: boolean;
  };
  metrics: {
    usersTotal: number;
    usersToday: number;
    usersDisabled: number;
    usersVerifiedEmail: number;
    activeSessions: number;
    bookmarksTotal: number;
    likesTotal: number;
    viewHistoryTotal: number;
    galleriesDisplayable: number;
    galleriesEnriched: number;
    galleriesHidden: number;
    tagsTotal: number;
  };
  syncStates: AdminSyncStateItem[];
  charts?: AdminOverviewCharts;
}

export interface AdminAuditLogItem {
  id: number;
  actorUserId: number | null;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminAuditLogsResponse {
  items: AdminAuditLogItem[];
  total: number;
  has_next: boolean;
  next_offset: number;
}

export type AdminUserFilter = "all" | "disabled" | "verified";

export const ADMIN_USER_FILTERS: readonly AdminUserFilter[] = [
  "all",
  "disabled",
  "verified",
] as const;

const ADMIN_USER_FILTER_SET = new Set<string>(ADMIN_USER_FILTERS);

/**
 * Normalize an arbitrary `?filter=` query value for `/api/admin/users`,
 * defaulting safely to `"all"`.
 */
export function normalizeAdminUserFilter(
  raw: string | string[] | null | undefined
): AdminUserFilter {
  return normalizeEnumParam(raw, ADMIN_USER_FILTER_SET, "all");
}

export interface AdminUserSummary {
  id: number;
  username: string;
  role: UserRole;
  mustChangePassword: boolean;
  hasEmail: boolean;
  emailMasked: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  historyPaused: boolean;
  createdAt: string;
  bookmarkCount: number;
  likeCount: number;
  activeSessionCount: number;
}

export interface AdminUsersResponse {
  items: AdminUserSummary[];
  total: number;
  has_next: boolean;
  next_offset: number;
}

export type AdminGalleryFilter = "all" | "hidden" | "unenriched";

export const ADMIN_GALLERY_FILTERS: readonly AdminGalleryFilter[] = [
  "all",
  "hidden",
  "unenriched",
] as const;

const ADMIN_GALLERY_FILTER_SET = new Set<string>(ADMIN_GALLERY_FILTERS);

/**
 * Normalize an arbitrary `?filter=` query value for `/api/admin/galleries`,
 * defaulting safely to `"all"`.
 */
export function normalizeAdminGalleryFilter(
  raw: string | string[] | null | undefined
): AdminGalleryFilter {
  return normalizeEnumParam(raw, ADMIN_GALLERY_FILTER_SET, "all");
}

export interface AdminGallerySummary {
  id: number;
  title: string;
  category: string | null;
  imageCount: number;
  uploadedImages: number;
  coverImageId: number | null;
  likeCount: number;
  hiddenAt: string | null;
  enrichedAt: string | null;
  updatedAt: string;
}

export interface AdminGalleriesResponse {
  items: AdminGallerySummary[];
  total: number;
  has_next: boolean;
  next_offset: number;
}

export type AdminPopularWindow = "day" | "week" | "month" | "all";
export type AdminPopularRemoveWindow = AdminPopularWindow | "all_windows";

export interface AdminPopularItem {
  rank: number;
  galleryId: number;
  title: string;
  category: string | null;
  coverId: number | null;
  imageCount: number;
  score: number;
  likeCount: number;
  hidden: boolean;
}

export interface AdminPopularResponse {
  window: AdminPopularWindow;
  total: number;
  items: AdminPopularItem[];
}
export interface MeBookmarkMutationResponse {
  galleryId: number;
  bookmarked: boolean;
}

export interface MeInteractionsResponse {
  authenticated: boolean;
  bookmarks: number[];
  likes: number[];
}

export interface InteractionBroadcastMessage {
  type: "interaction-changed";
  userId: number;
  galleryId: number;
  bookmarked?: boolean;
  liked?: boolean;
  likeCount?: number;
}

export interface InteractionChangeEventDetail {
  galleryId: number;
  bookmarked?: boolean;
  liked?: boolean;
  likeCount?: number;
}

export const ME_INTERACTIONS_MAX_IDS = 50;
export const INTERACTIONS_BROADCAST_CHANNEL = "veil-interactions";
export const INTERACTION_CHANGE_EVENT = "veil:interaction-change";
const MAX_PG_INT32 = 2_147_483_647;

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 24;
export const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,24}$/;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const VERIFICATION_CODE_PATTERN = /^\d{6}$/;

export const RESERVED_USERNAME_PREFIXES = [
  "admin",
  "root",
  "system",
  "veil",
] as const;

export const RESERVED_USERNAMES = [
  "admin",
  "administrator",
  "root",
  "system",
  "null",
  "undefined",
  "veil",
  "moderator",
  "support",
  "official",
] as const;

export const ACCOUNT_UNAVAILABLE_MESSAGE = "账号服务暂时繁忙，请稍后再试";
export const UNBOUND_EMAIL_WARNING =
  "无需绑定邮箱即可注册；未绑定邮箱将无法找回密码，可在登录后前往账号设置补充";

export type ValidationResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

/**
 * Check whether a lowercased username matches any reserved exact name or prefix.
 */
export function isReservedUsername(usernameLower: string): boolean {
  if ((RESERVED_USERNAMES as readonly string[]).includes(usernameLower)) {
    return true;
  }
  return RESERVED_USERNAME_PREFIXES.some((prefix) =>
    usernameLower.startsWith(prefix)
  );
}

/**
 * Trim and validate a Member username (3-24 ASCII letters, digits, `_`, `-`).
 */
export function validateUsername(
  raw: unknown
): ValidationResult<{ username: string; usernameLower: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的用户名" };
  }
  const username = raw.trim();
  if (!USERNAME_PATTERN.test(username)) {
    return {
      ok: false,
      error: "用户名需为 3–24 位字母、数字、下划线或连字符",
    };
  }
  const usernameLower = username.toLowerCase();
  if (isReservedUsername(usernameLower)) {
    return { ok: false, error: "该用户名不可用，请更换其他用户名" };
  }
  return { ok: true, username, usernameLower };
}

/**
 * Validate a Member password (8-128 chars) without trimming spaces.
 */
export function validatePassword(
  raw: unknown
): ValidationResult<{ password: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的密码" };
  }
  if (raw.length < PASSWORD_MIN_LENGTH || raw.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: "密码长度需在 8–128 位之间" };
  }
  return { ok: true, password: raw };
}

/**
 * Trim and validate a standard email address.
 */
export function validateEmail(
  raw: unknown
): ValidationResult<{ email: string; emailLower: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const email = raw.trim();
  if (email.length < 5 || email.length > 254 || /\s/.test(email)) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..")
  ) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const domainLabels = domain.split(".");
  if (
    domainLabels.length < 2 ||
    domainLabels.some(
      (label) =>
        label.length === 0 ||
        label.startsWith("-") ||
        label.endsWith("-") ||
        !/^[a-zA-Z0-9-]+$/.test(label)
    ) ||
    domainLabels[domainLabels.length - 1]!.length < 2
  ) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  return { ok: true, email, emailLower: email.toLowerCase() };
}

/**
 * Trim and validate a 6-digit numeric verification code.
 */
export function validateVerificationCode(
  raw: unknown
): ValidationResult<{ code: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入 6 位数字验证码" };
  }
  const code = raw.trim();
  if (!VERIFICATION_CODE_PATTERN.test(code)) {
    return { ok: false, error: "请输入 6 位数字验证码" };
  }
  return { ok: true, code };
}

/**
 * Parse a strict positive 32-bit integer gallery ID (`1..2147483647`).
 */
export function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 && raw <= MAX_PG_INT32
      ? raw
      : null;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_PG_INT32) {
    return null;
  }
  return parsed;
}

/**
 * Parse a comma-separated list of positive 32-bit gallery IDs, preserving first-seen uniqueness
 * and capping at `max` entries (default 50).
 */
export function parsePositiveIntIdList(
  raw: string | null | undefined,
  max = ME_INTERACTIONS_MAX_IDS
): number[] {
  if (!raw) return [];
  const cap = Math.max(0, max);
  if (cap === 0) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const part of raw.split(",")) {
    const id = parsePositiveIntId(part);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= cap) break;
  }
  return result;
}

export const ME_PAGING_MAX_OFFSET = 100_000;

export type MePagingValidationResult =
  | { ok: true; limit: number; offset: number }
  | { ok: false; error: string };

/**
 * Parse and clamp `limit` (`1..maxLimit`, default `defaultLimit`) and `offset` (`0..maxOffset`)
 * query parameters safely, rejecting non-strict integers and capping out-of-range values so
 * unsafe or >bigint numbers never reach PostgreSQL.
 */
export function parseMePaging(
  searchParams: URLSearchParams,
  defaultLimit = 24,
  maxLimit = 48,
  maxOffset = ME_PAGING_MAX_OFFSET
): { limit: number; offset: number } {
  const safeMaxLimit = Math.max(1, Math.floor(maxLimit));
  const safeDefaultLimit = Math.min(safeMaxLimit, Math.max(1, Math.floor(defaultLimit)));
  const safeMaxOffset = Math.max(0, Math.floor(maxOffset));

  const rawLimit = searchParams.get("limit")?.trim() ?? "";
  let limit = safeDefaultLimit;
  if (rawLimit !== "" && /^-?\d+$/.test(rawLimit)) {
    const parsedLimit = Number(rawLimit);
    if (!Number.isSafeInteger(parsedLimit)) {
      limit = rawLimit.startsWith("-") ? 1 : safeMaxLimit;
    } else {
      limit = Math.min(safeMaxLimit, Math.max(1, parsedLimit));
    }
  }

  const rawOffset = searchParams.get("offset")?.trim() ?? "";
  let offset = 0;
  if (rawOffset !== "" && /^-?\d+$/.test(rawOffset)) {
    const parsedOffset = Number(rawOffset);
    if (!Number.isSafeInteger(parsedOffset)) {
      offset = rawOffset.startsWith("-") ? 0 : safeMaxOffset;
    } else {
      offset = Math.min(safeMaxOffset, Math.max(0, parsedOffset));
    }
  }

  return { limit, offset };
}

/**
 * Strictly validate `limit` (`>= 1`, clamped to `maxLimit`) and `offset` (`0..maxOffset`)
 * query parameters for `/api/me/*` and `/api/admin/*` list endpoints.
 * Rejects non-decimal strings, non-safe integers, `limit < 1`, or `offset > maxOffset`.
 */
export function validateMePaging(
  searchParams: URLSearchParams,
  defaultLimit = 24,
  maxLimit = 48,
  maxOffset = ME_PAGING_MAX_OFFSET
): MePagingValidationResult {
  const safeMaxLimit = Math.max(1, Math.floor(maxLimit));
  const safeDefaultLimit = Math.min(safeMaxLimit, Math.max(1, Math.floor(defaultLimit)));
  const safeMaxOffset = Math.max(0, Math.floor(maxOffset));

  let limit = safeDefaultLimit;
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null && rawLimit.trim() !== "") {
    const trimmed = rawLimit.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: "无效的分页参数" };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { ok: false, error: "无效的分页参数" };
    }
    limit = Math.min(safeMaxLimit, parsed);
  }

  let offset = 0;
  const rawOffset = searchParams.get("offset");
  if (rawOffset !== null && rawOffset.trim() !== "") {
    const trimmed = rawOffset.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: "无效的分页参数" };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > safeMaxOffset) {
      return { ok: false, error: "无效的分页参数" };
    }
    offset = parsed;
  }

  return { ok: true, limit, offset };
}

/**
 * Normalize a timestamp (`Date | string | null | undefined`) into an ISO-8601 string,
 * returning `null` when absent, empty, or non-date.
 */
export function toOptionalIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
  }
  return null;
}

/**
 * Normalize a timestamp into an ISO-8601 string, falling back to Unix epoch
 * (`1970-01-01T00:00:00.000Z`) when missing.
 */
export function toIsoString(value: unknown): string {
  return toOptionalIso(value) ?? new Date(0).toISOString();
}
