const URL_CREDENTIAL_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^@\n\r/]+)@/g;
const KV_QUOTED_PASSWORD_RE =
  /(\b(?:password|passwd|pwd)=)(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/gi;
const KV_UNQUOTED_PASSWORD_RE = /(\b(?:password|passwd|pwd)=)([^\s&;'"]+)/gi;

/**
 * Redact embedded connection-string URLs, credentials, and quoted/unquoted
 * password parameters before database diagnostics reach logs or thrown Errors.
 */
export function redactConnectionStrings(
  text: string,
  extraSecrets: readonly string[] = []
): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (secret && secret.length > 0 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_DB_URL]");
    }
  }
  return out
    .replace(URL_CREDENTIAL_RE, "$1***@")
    .replace(KV_QUOTED_PASSWORD_RE, "$1'***'")
    .replace(KV_UNQUOTED_PASSWORD_RE, "$1***");
}

/**
 * Extract a credential-free diagnostic message from an unknown database error.
 */
export function sanitizeDbErrorMessage(
  error: unknown,
  extraSecrets: readonly string[] = []
): string {
  const raw =
    error instanceof Error
      ? error.message || error.name || "Database error"
      : typeof error === "string"
        ? error
        : String(error ?? "Database error");
  return redactConnectionStrings(raw, extraSecrets);
}

/**
 * Normalize an unknown database error into a safe Error instance without raw
 * connection-string credentials or unsanitized nested cause objects.
 */
export function sanitizeDbError(
  error: unknown,
  extraSecrets: readonly string[] = []
): Error {
  const sanitized = new Error(sanitizeDbErrorMessage(error, extraSecrets));
  if (error instanceof Error) {
    sanitized.name = error.name || "Error";
    if (error.stack) {
      sanitized.stack = redactConnectionStrings(error.stack, extraSecrets);
    }
    const maybeCode = (error as { code?: unknown }).code;
    if (typeof maybeCode === "string" || typeof maybeCode === "number") {
      (sanitized as Error & { code?: string | number }).code = maybeCode;
    }
  }
  return sanitized;
}

/**
 * Return true when an unknown database error represents a PostgreSQL `unique_violation` (`23505`).
 */
export function isPgUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      (error as { code?: unknown }).code === "23505"
  );
}
