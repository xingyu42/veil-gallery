import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Load `.env.local` or `.env` into `process.env` for local CLI execution
 * when database env vars are not already exported by the shell / CI runner.
 */
export function loadLocalEnv(): void {
  if (process.env.DATABASE_URL || process.env.POSTGRES_URL) return;
  const loader = (process as { loadEnvFile?: (path: string) => void })
    .loadEnvFile;
  if (typeof loader !== "function") return;
  for (const file of [".env.local", ".env"]) {
    const fullPath = resolve(process.cwd(), file);
    if (existsSync(fullPath)) {
      try {
        loader(fullPath);
      } catch {
        // Ignore malformed optional env file
      }
    }
  }
}
