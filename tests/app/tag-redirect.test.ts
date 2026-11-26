import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/tag/[name]/route";

async function captureRedirect(name: string): Promise<{
  status: number;
  location: string | null;
}> {
  const req = new NextRequest(`http://localhost:3000/tag/${name}`);
  const res = await GET(req, { params: Promise.resolve({ name }) });
  return {
    status: res.status,
    location: res.headers.get("location"),
  };
}

describe("/tag/[name] permanent redirect", () => {
  it("returns a real HTTP 308 response with Location to /search?tag=<encodedName> for encoded CJK tags", async () => {
    const redirect = await captureRedirect(encodeURIComponent("丝袜"));
    expect(redirect.status).toBe(308);
    expect(redirect.location).toBe("/search?tag=%E4%B8%9D%E8%A2%9C");
  });

  it("properly URL-encodes special characters and decoded tag names", async () => {
    const rawCoser = await captureRedirect("Coser@星之迟迟");
    expect(rawCoser.status).toBe(308);
    expect(rawCoser.location).toBe(
      `/search?tag=${encodeURIComponent("Coser@星之迟迟")}`
    );

    const encodedCoser = await captureRedirect(
      encodeURIComponent("Coser@星之迟迟")
    );
    expect(encodedCoser.status).toBe(308);
    expect(encodedCoser.location).toBe(
      `/search?tag=${encodeURIComponent("Coser@星之迟迟")}`
    );
  });

  it("handles literal percent characters and blank tag names safely", async () => {
    const percentRedirect = await captureRedirect("100%");
    expect(percentRedirect.status).toBe(308);
    expect(percentRedirect.location).toBe("/search?tag=100%25");

    const blankRedirect = await captureRedirect("   ");
    expect(blankRedirect.status).toBe(308);
    expect(blankRedirect.location).toBe("/search");
  });
});
