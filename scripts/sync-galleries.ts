import { syncGalleries } from "../src/lib/search-sync";
import { parseIntArg, requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("sync:galleries");

  const args = process.argv.slice(2);
  const full = args.includes("--full");
  const startOffsetOverride = parseIntArg(args, "--offset=", 0);
  const batchSize = parseIntArg(args, "--batch-size=");
  const maxDurationMinutes = parseIntArg(args, "--max-duration-minutes=");
  const maxDurationMs =
    maxDurationMinutes !== undefined ? maxDurationMinutes * 60_000 : undefined;

  const result = await syncGalleries(db, {
    mode: full ? "full" : "incremental",
    startOffsetOverride,
    batchSize,
    maxDurationMs,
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
    if (result.stoppedReason === "time_budget") {
      // Dedicated exit code 75 signals the workflow loop to resume in a fresh invocation.
      process.exit(75);
    }
    return;
  }

  console.log("[sync:galleries] Complete:", JSON.stringify(result));
}

main().catch((error) => {
  console.error("[sync:galleries] Failed:", error);
  process.exit(1);
});
