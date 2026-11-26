import { getDb } from "../src/lib/db";
import { syncGalleries } from "../src/lib/search-sync";
import { loadLocalEnv } from "./load-env";

function parseIntArg(args: string[], prefix: string): number | undefined {
  const match = args.find((arg) => arg.startsWith(prefix));
  if (!match) return undefined;
  const parsed = Number.parseInt(match.slice(prefix.length), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function main(): Promise<void> {
  loadLocalEnv();
  const db = getDb();
  if (!db) {
    console.error(
      "[sync:galleries] Missing DATABASE_URL (or POSTGRES_URL) environment variable."
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const full = args.includes("--full");
  const startOffsetOverride = parseIntArg(args, "--offset=");
  const batchSize = parseIntArg(args, "--batch-size=");

  const result = await syncGalleries(db, {
    mode: full ? "full" : "incremental",
    startOffsetOverride,
    batchSize,
    onProgress: ({ offset, total, upsertedCount, pagesFetched }) => {
      if (pagesFetched === 1 || pagesFetched % 10 === 0) {
        console.log(
          `[sync:galleries] offset=${offset}/${total} upserted=${upsertedCount} pages=${pagesFetched}`
        );
      }
    },
  });

  console.log("[sync:galleries] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:galleries] Failed:", error);
  process.exit(1);
});
