/**
 * Next.js server startup instrumentation hook.
 * Lazily runs fail-open initial Administrator bootstrap strictly inside the Node.js runtime.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootstrapInitialAdminSafely } = await import("@/lib/admin-bootstrap");
    await bootstrapInitialAdminSafely();
  }
}
