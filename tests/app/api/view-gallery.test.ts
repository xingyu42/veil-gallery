import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGalleryHidden: vi.fn(),
  checkGalleryViewIpRateLimit: vi.fn(),
  checkGalleryViewRateLimit: vi.fn(),
  recordGalleryView: vi.fn(),
}));

vi.mock("@/lib/gallery-hidden", () => ({
  isGalleryHidden: mocks.isGalleryHidden,
}));

vi.mock("@/lib/rate-limit", () => ({
  checkGalleryViewIpRateLimit: mocks.checkGalleryViewIpRateLimit,
  checkGalleryViewRateLimit: mocks.checkGalleryViewRateLimit,
}));

vi.mock("@/lib/gallery-views", () => ({
  recordGalleryView: mocks.recordGalleryView,
}));

import { POST, runtime } from "@/app/api/view/gallery/route";

function makeReq(
  body: unknown,
  headers: Record<string, string> = { "x-real-ip": "1.2.3.4" }
): NextRequest {
  return new NextRequest("http://localhost:3000/api/view/gallery", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isGalleryHidden.mockResolvedValue(false);
  mocks.checkGalleryViewIpRateLimit.mockResolvedValue({ allowed: true });
  mocks.checkGalleryViewRateLimit.mockResolvedValue({ allowed: true });
  mocks.recordGalleryView.mockResolvedValue(undefined);
});

describe("POST /api/view/gallery", () => {
  it("runs on nodejs runtime and rejects malformed bodies or non-positive IDs with 400", async () => {
    expect(runtime).toBe("nodejs");

    const badJson = await POST(makeReq("{invalid"));
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("Cache-Control")).toBe("no-store");

    const badId = await POST(makeReq({ id: 0, title: "x" }));
    expect(badId.status).toBe(400);
    expect(mocks.checkGalleryViewIpRateLimit).not.toHaveBeenCalled();
    expect(mocks.checkGalleryViewRateLimit).not.toHaveBeenCalled();
    expect(mocks.isGalleryHidden).not.toHaveBeenCalled();
  });

  it("enforces per-IP view budget BEFORE per-gallery dedupe, isGalleryHidden, or recording view", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    mocks.checkGalleryViewIpRateLimit.mockResolvedValueOnce({ allowed: false });

    const res = await POST(
      makeReq(
        {
          id: 999,
          title: "Rotated Gallery",
          coverId: 9001,
          category: "Cat",
          imageCount: 70,
        },
        { "x-real-ip": "198.51.100.7" }
      )
    );
    infoSpy.mockRestore();

    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.checkGalleryViewIpRateLimit).toHaveBeenCalledWith(
      "198.51.100.7"
    );
    expect(mocks.checkGalleryViewRateLimit).not.toHaveBeenCalled();
    expect(mocks.isGalleryHidden).not.toHaveBeenCalled();
    expect(mocks.recordGalleryView).not.toHaveBeenCalled();
  });

  it("rate-limits BEFORE querying isGalleryHidden or recording view", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    mocks.checkGalleryViewRateLimit.mockResolvedValueOnce({ allowed: false });

    const res = await POST(
      makeReq(
        {
          id: 447,
          title: "Flooded Gallery",
          coverId: 9001,
          category: "Cat",
          imageCount: 70,
        },
        { "x-forwarded-for": "1.1.1.1, 203.0.113.88" }
      )
    );
    infoSpy.mockRestore();

    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.checkGalleryViewRateLimit).toHaveBeenCalledWith(
      "203.0.113.88",
      447
    );
    expect(mocks.isGalleryHidden).not.toHaveBeenCalled();
    expect(mocks.recordGalleryView).not.toHaveBeenCalled();
  });

  it("checks rate limit then skips recordGalleryView cleanly with 204 when gallery is hidden", async () => {
    mocks.isGalleryHidden.mockResolvedValueOnce(true);

    const res = await POST(
      makeReq({
        id: 447,
        title: "Hidden Gallery",
        coverId: 9001,
        category: "Cat",
        imageCount: 70,
      })
    );

    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.checkGalleryViewRateLimit).toHaveBeenCalledWith("1.2.3.4", 447);
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447);
    expect(mocks.recordGalleryView).not.toHaveBeenCalled();
  });

  it("records view when gallery is not hidden and allowed by rate limit", async () => {
    const res = await POST(
      makeReq({
        id: 447,
        title: "Visible Gallery",
        coverId: 9001,
        category: "Cat",
        imageCount: 70,
      })
    );

    expect(res.status).toBe(204);
    expect(mocks.checkGalleryViewRateLimit).toHaveBeenCalledWith("1.2.3.4", 447);
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447);
    expect(mocks.recordGalleryView).toHaveBeenCalledWith({
      id: 447,
      title: "Visible Gallery",
      coverId: 9001,
      category: "Cat",
      imageCount: 70,
    });
  });
});
