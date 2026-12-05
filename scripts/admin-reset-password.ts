import {
  formatCredentialBanner,
  resetAdminPassword,
} from "../src/lib/admin-bootstrap";
import { requireDb } from "./cli-helpers";

async function main(): Promise<void> {
  const db = requireDb("admin:reset-password");
  const result = await resetAdminPassword(db);

  console.log(
    formatCredentialBanner(
      "[Veil Gallery] Administrator Password Reset",
      result.username,
      result.temporaryPassword,
      "All active sessions revoked. Change this password after signing in."
    )
  );
}

main().catch((error) => {
  console.error("[admin:reset-password] Failed:", error);
  process.exit(1);
});
