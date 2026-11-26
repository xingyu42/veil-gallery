import { syncTags } from "../src/lib/search-tags";
import { parseIntArg, requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("sync:tags");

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

  if (result.stoppedEarly) {
    console.log(
      `[sync:tags] Paused (${result.stoppedReason}) with checkpoint saved:`,
      JSON.stringify(result)
    );
    return;
  }

  console.log("[sync:tags] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:tags] Failed:", error);
  process.exit(1);
});
