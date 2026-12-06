import { ensureAccountSchema } from "../src/lib/account-schema";
import { ensureInitialAdmin } from "../src/lib/admin-bootstrap";
import { ensureSearchSchema } from "../src/lib/search-schema";
import { requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("db:migrate");
  const capabilities = await ensureSearchSchema(db);
  await ensureAccountSchema(db);
  await ensureInitialAdmin(db);
  console.log("[db:migrate] Schema ready:", JSON.stringify(capabilities));
}

main().catch((error) => {
  console.error("[db:migrate] Failed:", error);
  process.exit(1);
});
