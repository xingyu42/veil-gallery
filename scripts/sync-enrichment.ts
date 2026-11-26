import { getDb } from "../src/lib/db";
import {
  DEFAULT_ENRICHMENT_SYNC_DELAY_MS,
  clampEnrichmentBatchLimit,
  syncGalleryEnrichment,
} from "../src/lib/search-enrichment-sync";
import { loadLocalEnv } from "./load-env";

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseIntArg(args: string[], prefix: string): number | undefined {
  const match = args.find((arg) => arg.startsWith(prefix));
  if (!match) return undefined;
  return parsePositiveInt(match.slice(prefix.length));
}

async function main(): Promise<void> {
  loadLocalEnv();
  const db = getDb();
  if (!db) {
    console.error(
      "[sync:enrichment] Missing DATABASE_URL (or POSTGRES_URL) environment variable."
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const requestedLimit =
    parseIntArg(args, "--limit=") ??
    parsePositiveInt(process.env.ENRICHMENT_BATCH_LIMIT);
  const limit = clampEnrichmentBatchLimit(requestedLimit);

  const requestedDelay =
    parseIntArg(args, "--delay-ms=") ??
    parsePositiveInt(process.env.ENRICHMENT_DELAY_MS);
  const minDelayMs = Math.max(
    DEFAULT_ENRICHMENT_SYNC_DELAY_MS,
    requestedDelay ?? DEFAULT_ENRICHMENT_SYNC_DELAY_MS
  );

  const result = await syncGalleryEnrichment(db, {
    limit,
    minDelayMs,
    onProgress: ({
      galleryId,
      processedCount,
      selectedCount,
      enrichedCount,
    }) => {
      if (
        processedCount === 1 ||
        processedCount === selectedCount ||
        processedCount % 10 === 0
      ) {
        console.log(
          `[sync:enrichment] progress=${processedCount}/${selectedCount} gallery=${galleryId} enriched=${enrichedCount}`
        );
      }
    },
  });

  console.log("[sync:enrichment] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:enrichment] Failed:", error);
  process.exit(1);
});
