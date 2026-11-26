import { syncGalleries } from "../src/lib/search-sync";
import { parseIntArg, requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("sync:galleries");

  const args = process.argv.slice(2);
  const full = args.includes("--full");
  const startOffsetOverride = parseIntArg(args, "--offset=", 0);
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

  if (result.stoppedEarly) {
    console.log(
      `[sync:galleries] Paused (${result.stoppedReason}) with checkpoint saved:`,
      JSON.stringify(result)
    );
    return;
  }

  console.log("[sync:galleries] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:galleries] Failed:", error);
  process.exit(1);
});
