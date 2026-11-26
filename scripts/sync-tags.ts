import { getDb } from "../src/lib/db";
import { syncTags } from "../src/lib/search-tags";
import { loadLocalEnv } from "./load-env";

function parseIntArg(args: string[], prefix: string): number | undefined {
  const match = args.find((arg) => arg.startsWith(prefix));
  if (!match) return undefined;
  const parsed = Number.parseInt(match.slice(prefix.length), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

async function main(): Promise<void> {
  loadLocalEnv();
  const db = getDb();
  if (!db) {
    console.error(
      "[sync:tags] Missing DATABASE_URL (or POSTGRES_URL) environment variable."
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const batchSize = parseIntArg(args, "--batch-size=");

  const result = await syncTags(db, {
    batchSize,
    onProgress: ({ offset, total, upsertedCount, pagesFetched }) => {
      console.log(
        `[sync:tags] offset=${offset}/${total} upserted=${upsertedCount} pages=${pagesFetched}`
      );
    },
  });

  console.log("[sync:tags] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:tags] Failed:", error);
  process.exit(1);
});
