import { describe, expect, it } from "vitest";
import {
  redactConnectionStrings,
  sanitizeDbError,
  sanitizeDbErrorMessage,
} from "@/lib/db-error";

describe("db-error credential sanitization", () => {
  it("redacts connection-string credentials, quoted libpq passwords, and exact URL values", () => {
    const msg = redactConnectionStrings(
      "NeonDbError: Error connecting to postgres://admin:topSecret#123@db.example.com:5432/app?sslmode=require password='example secret' passwd=\"q \\\"w\\\"\" key=ok password=plainSecret",
      ["host=secret-host password='example secret' dbname=app"]
    );
    expect(msg).not.toContain("admin");
    expect(msg).not.toContain("topSecret#123");
    expect(msg).not.toContain("example secret");
    expect(msg).not.toContain("plainSecret");
    expect(msg).not.toContain('q "w"');
    expect(msg).toContain("postgres://***@db.example.com:5432/app");
    expect(msg).toContain("password='***'");
    expect(msg).toContain("password=***");
  });

  it("returns sanitized Error preserving name, code, and non-secret messages", () => {
    const raw = Object.assign(
      new Error('index "galleries_bm25_idx" does not exist'),
      { code: "42P01" }
    );
    const clean = sanitizeDbError(raw);
    expect(clean.message).toBe('index "galleries_bm25_idx" does not exist');
    expect((clean as Error & { code?: string }).code).toBe("42P01");

    expect(
      sanitizeDbErrorMessage("https://user:pw@host.invalid/sql failed")
    ).toBe("https://***@host.invalid/sql failed");
  });
});
