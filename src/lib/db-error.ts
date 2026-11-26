const URL_CREDENTIAL_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^@\s/]+)@/g;
const KV_PASSWORD_RE = /(\b(?:password|passwd)=)([^\s&;'"]+)/gi;

/**
 * Redact embedded connection-string credentials and password parameters
 * before database diagnostics reach server logs or thrown Error objects.
 */
export function redactConnectionStrings(text: string): string {
  return text
    .replace(URL_CREDENTIAL_RE, "$1***@")
    .replace(KV_PASSWORD_RE, "$1***");
}

/**
 * Extract a credential-free diagnostic message from an unknown database error.
 */
export function sanitizeDbErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message || error.name || "Database error"
      : typeof error === "string"
        ? error
        : String(error ?? "Database error");
  return redactConnectionStrings(raw);
}

/**
 * Normalize an unknown database error into a safe Error instance without raw
 * connection-string credentials or unsanitized nested cause objects.
 */
export function sanitizeDbError(error: unknown): Error {
  const sanitized = new Error(sanitizeDbErrorMessage(error));
  if (error instanceof Error) {
    sanitized.name = error.name || "Error";
    if (error.stack) {
      sanitized.stack = redactConnectionStrings(error.stack);
    }
    const maybeCode = (error as { code?: unknown }).code;
    if (typeof maybeCode === "string" || typeof maybeCode === "number") {
      (sanitized as Error & { code?: string | number }).code = maybeCode;
    }
  }
  return sanitized;
}
