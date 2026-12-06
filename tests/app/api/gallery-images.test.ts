import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getGalleryImages: vi.fn(),
  isGalleryHidden: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  getGalleryImages: mocks.getGalleryImages,
}));

vi.mock("@/lib/gallery-hidden", () => ({
  isGalleryHidden: mocks.isGalleryHidden,
}));

import { dynamic, GET } from "@/app/api/gallery/[id]/images/route";

function makeReq(id: string, query = ""): NextRequest {
  return new NextRequest(
    `http://localhost:3000/api/gallery/${id}/images${query}`
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isGalleryHidden.mockResolvedValue(false);
  mocks.getGalleryImages.mockResolvedValue({
    items: [{ id: 10, image_id: 1001, width: 800, height: 1200 }],
    total: 70,
    limit: 20,
    offset: 0,
    has_prev: false,
    has_next: true,
  });
});

describe("GET /api/gallery/[id]/images", () => {
  it("runs dynamically (no 5-min static freeze) and returns 404 no-store for invalid IDs", async () => {
    expect(dynamic).toBe("force-dynamic");

    for (const badId of ["0", "-3", "abc", "12.5"]) {
      const res = await GET(makeReq(badId), {
        params: Promise.resolve({ id: badId }),
      });
      expect(res.status).toBe(404);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      await expect(res.json()).resolves.toEqual({ error: "Not Found" });
    }
    expect(mocks.isGalleryHidden).not.toHaveBeenCalled();
    expect(mocks.getGalleryImages).not.toHaveBeenCalled();
  });

  it("blocks hidden galleries immediately with 404 and Cache-Control: no-store without hitting upstream", async () => {
    mocks.isGalleryHidden.mockResolvedValueOnce(true);

    const res = await GET(makeReq("447", "?offset=20&limit=20"), {
      params: Promise.resolve({ id: "447" }),
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ error: "Not Found" });
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447);
    expect(mocks.getGalleryImages).not.toHaveBeenCalled();
  });

  it("serves paginated images with bounded short Cache-Control when gallery is visible", async () => {
    const res = await GET(makeReq("447", "?offset=20&limit=20&total=70"), {
      params: Promise.resolve({ id: "447" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=60"
    );
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447);
    expect(mocks.getGalleryImages).toHaveBeenCalledWith("447", 20, 20, 70, 20);
  });
});
