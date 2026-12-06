import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/lib/auth-crypto";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  evictSessionCaches: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    evictSessionCaches: mocks.evictSessionCaches,
  };
});

import {
  bootstrapInitialAdminSafely,
  ensureInitialAdmin,
  generateBootstrapPassword,
  resetAdminPassword,
} from "@/lib/admin-bootstrap";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evictSessionCaches.mockResolvedValue(undefined);
});

describe("admin-bootstrap", () => {
  it("generates high-entropy 20-character URL-safe bootstrap passwords", () => {
    const a = generateBootstrapPassword();
    const b = generateBootstrapPassword();
    expect(a).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(a).not.toBe(b);
  });

  it("idempotently inserts initial admin once, prints boxed banner only when RETURNING yields a row, and is silent on re-run", async () => {
    let adminExists = false;
    let storedPasswordHash = "";
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+1\s+FROM\s+users/i.test(sql) && !/INSERT\s+INTO/i.test(sql)) {
          return adminExists ? [{ "?column?": 1 }] : [];
        }
        if (/INSERT\s+INTO\s+users/i.test(sql)) {
          if (adminExists) return [];
          adminExists = true;
          storedPasswordHash = String(params[0] ?? "");
          return [{ id: 1 }];
        }
        return [];
      }),
    };

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const first = await ensureInitialAdmin(db);
    expect(first.created).toBe(true);
    expect(first.username).toBe("admin");
    expect(first.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(await verifyPassword(first.temporaryPassword!, storedPasswordHash)).toBe(
      true
    );

    // Atomic conditional INSERT with WHERE NOT EXISTS ... RETURNING id
    const insertCall = queries.find((q) => /INSERT\s+INTO\s+users/i.test(q.sql));
    expect(insertCall).toBeDefined();
    expect(insertCall!.sql).toMatch(/WHERE\s+NOT\s+EXISTS/i);
    expect(insertCall!.sql).toMatch(/RETURNING\s+id/i);
    expect(insertCall!.sql).toMatch(/must_change_password/i);

    // Banner printed once with username + initial password + change reminder
    expect(logSpy).toHaveBeenCalledTimes(1);
    const banner = String(logSpy.mock.calls[0]?.[0] ?? "");
    expect(banner).toContain("admin");
    expect(banner).toContain(first.temporaryPassword!);
    expect(banner).toMatch(/修改|password/i);

    // Second run: zero writes, zero banner output
    logSpy.mockClear();
    queries.length = 0;
    const second = await ensureInitialAdmin(db);
    expect(second).toEqual({
      created: false,
      username: "admin",
      temporaryPassword: null,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/SELECT\s+1\s+FROM\s+users/i);
    expect(logSpy).not.toHaveBeenCalled();

    // Concurrent race where initial SELECT saw nothing but INSERT lost WHERE NOT EXISTS race -> no banner
    adminExists = false;
    logSpy.mockClear();
    const raceDb: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+1\s+FROM\s+users/i.test(sql) && !/INSERT\s+INTO/i.test(sql)) {
          return [];
        }
        return [];
      }),
    };
    const lostRace = await ensureInitialAdmin(raceDb);
    expect(lostRace).toEqual({
      created: false,
      username: "admin",
      temporaryPassword: null,
    });
    expect(logSpy).not.toHaveBeenCalled();

    logSpy.mockRestore();
  });

  it("resets or inserts admin, clears disabled state, marks must_change_password=TRUE, and atomically revokes all sessions in one CTE", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [{ id: "9", session_version: "4", token_hashes: ["adm-h1", "adm-h2"] }];
      }),
    };

    const result = await resetAdminPassword(db);
    expect(result.userId).toBe(9);
    expect(result.username).toBe("admin");
    expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{20}$/);

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/WITH\s+upserted\s+AS/i);
    expect(queries[0]!.sql).toMatch(/ON\s+CONFLICT\s*\(\s*username_lower\s*\)\s*DO\s+UPDATE/i);
    expect(queries[0]!.sql).toMatch(/role\s*=\s*'admin'/i);
    expect(queries[0]!.sql).toMatch(/must_change_password\s*=\s*TRUE/i);
    expect(queries[0]!.sql).toMatch(/disabled_at\s*=\s*NULL/i);
    expect(queries[0]!.sql).toMatch(/disabled_reason\s*=\s*NULL/i);
    expect(queries[0]!.sql).toMatch(/session_version\s*=\s*users\.session_version\s*\+\s*1/i);
    expect(queries[0]!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(
      await verifyPassword(result.temporaryPassword, String(queries[0]!.params[0]))
    ).toBe(true);
    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(["adm-h1", "adm-h2"], {
      userId: 9,
      minSessionVersion: 4,
      clearDisabled: true,
    });

    // Redis outage during cache eviction must NOT prevent returning the new temporary password
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.evictSessionCaches.mockRejectedValueOnce(new Error("redis down"));
    const resilient = await resetAdminPassword(db);
    expect(resilient.userId).toBe(9);
    expect(resilient.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("memoizes bootstrapInitialAdminSafely and swallows DB failures without crashing boot", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failingDb: DbClient = {
      query: vi.fn().mockRejectedValue(
        new Error("postgres://user:secret@host/db relation users does not exist")
      ),
    };
    mocks.getDb.mockReturnValue(failingDb);

    await expect(bootstrapInitialAdminSafely()).resolves.toBeUndefined();
    await expect(bootstrapInitialAdminSafely()).resolves.toBeUndefined();

    // Process-level memoization: ran only once even across two invocations
    expect(mocks.getDb).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[1] ?? "")).not.toContain("secret");
    warnSpy.mockRestore();

    // Fresh module import when DB is unconfigured -> resolves cleanly with zero errors
    vi.resetModules();
    mocks.getDb.mockReturnValueOnce(null);
    const mod = await import("@/lib/admin-bootstrap");
    await expect(mod.bootstrapInitialAdminSafely()).resolves.toBeUndefined();
    expect(mocks.getDb).toHaveBeenCalledTimes(2);
  });

  it("wires ensureInitialAdmin into db:migrate, Node-only instrumentation, and admin:reset-password CLI", () => {
    const migrateSrc = readFileSync(
      resolve(process.cwd(), "scripts/db-migrate.ts"),
      "utf8"
    );
    expect(migrateSrc).toContain("ensureInitialAdmin");

    const instrumentationSrc = readFileSync(
      resolve(process.cwd(), "src/instrumentation.ts"),
      "utf8"
    );
    expect(instrumentationSrc).toContain('NEXT_RUNTIME === "nodejs"');
    expect(instrumentationSrc).toContain("@/lib/admin-bootstrap");
    expect(instrumentationSrc).toContain("bootstrapInitialAdminSafely");

    const resetScriptSrc = readFileSync(
      resolve(process.cwd(), "scripts/admin-reset-password.ts"),
      "utf8"
    );
    expect(resetScriptSrc).toContain("resetAdminPassword");
    expect(resetScriptSrc).toContain('requireDb("admin:reset-password")');

    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8")
    ) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.["admin:reset-password"]).toBe(
      "tsx scripts/admin-reset-password.ts"
    );
  });
});
