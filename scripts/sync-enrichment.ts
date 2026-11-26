import {
  DEFAULT_ENRICHMENT_SYNC_DELAY_MS,
  clampEnrichmentBatchLimit,
  syncGalleryEnrichment,
} from "../src/lib/search-enrichment-sync";
import { parseIntArg, parsePositiveInt, requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("sync:enrichment");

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

  if (result.stoppedEarly) {
    console.log(
      `[sync:enrichment] Paused (${result.stopReason}):`,
      JSON.stringify(result)
    );
    return;
  }

  console.log("[sync:enrichment] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:enrichment] Failed:", error);
  process.exit(1);
});
