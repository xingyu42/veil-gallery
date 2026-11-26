import { getDb } from "../src/lib/db";
import { ensureSearchSchema } from "../src/lib/search-schema";
import { loadLocalEnv } from "./load-env";

async function main(): Promise<void> {
  loadLocalEnv();
  const db = getDb();
  if (!db) {
    console.error(
      "[db:migrate] Missing DATABASE_URL (or POSTGRES_URL) environment variable."
    );
    process.exit(1);
  }

  const capabilities = await ensureSearchSchema(db);
  console.log("[db:migrate] Schema ready:", JSON.stringify(capabilities));
}

main().catch((error) => {
  console.error("[db:migrate] Failed:", error);
  process.exit(1);
});
