import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPgUniqueViolation,
  redactConnectionStrings,
  sanitizeDbError,
  sanitizeDbErrorMessage,
} from "@/lib/db-error";

const neonMocks = vi.hoisted(() => ({
  rawQuery: vi.fn(),
  neonFactory: vi.fn(),
}));

vi.mock("@neondatabase/serverless", () => ({
  neon: (url: string) => {
    neonMocks.neonFactory(url);
    return {
      query: neonMocks.rawQuery,
    };
  },
}));

describe("db-error credential sanitization", () => {
  const prevDbUrl = process.env.DATABASE_URL;

  afterEach(() => {
    vi.clearAllMocks();
    if (prevDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDbUrl;
    }
  });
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

  it("enforces cancellable online timeouts by default and bypasses timeouts when timeoutMs is null", async () => {
    const { getDb } = await import("@/lib/db");
    process.env.DATABASE_URL = "postgresql://user:secret@ep-test.neon.tech/neondb";

    let capturedSignal: AbortSignal | undefined;
    neonMocks.rawQuery.mockImplementationOnce(
      async (
        _sql: string,
        _params?: unknown[],
        opts?: { fetchOptions?: { signal?: AbortSignal } }
      ) => {
        capturedSignal = opts?.fetchOptions?.signal;
        return new Promise((_resolve, reject) => {
          capturedSignal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true }
          );
        });
      }
    );

    const onlineDb = getDb({ timeoutMs: 25 })!;
    await expect(onlineDb.query("SELECT 1", [])).rejects.toThrow(
      /DB_QUERY_TIMEOUT/i
    );
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(true);

    neonMocks.rawQuery.mockResolvedValueOnce([{ ok: 1 }]);
    const offlineDb = getDb({ timeoutMs: null })!;
    await expect(offlineDb.query("SELECT 1", [])).resolves.toEqual([{ ok: 1 }]);
    expect(neonMocks.rawQuery).toHaveBeenLastCalledWith("SELECT 1", []);
  });

  it("classifies PostgreSQL unique violation (23505) errors accurately", () => {
    expect(isPgUniqueViolation({ code: "23505" })).toBe(true);
    expect(isPgUniqueViolation(Object.assign(new Error("dup"), { code: "23505" }))).toBe(true);
    expect(isPgUniqueViolation({ code: "42P01" })).toBe(false);
    expect(isPgUniqueViolation(null)).toBe(false);
    expect(isPgUniqueViolation("23505")).toBe(false);
  });
});
