import { describe, expect, it } from "vitest";
import TagPage from "@/app/tag/[name]/page";

async function captureRedirect(name: string): Promise<{
  message: string;
  digest: string;
}> {
  try {
    await TagPage({ params: Promise.resolve({ name }) });
  } catch (error) {
    if (error instanceof Error && "digest" in error) {
      return {
        message: error.message,
        digest: String((error as { digest: unknown }).digest),
      };
    }
    throw error;
  }
  throw new Error(`Expected TagPage(${JSON.stringify(name)}) to redirect`);
}

describe("/tag/[name] permanent redirect", () => {
  it("returns a 308 permanentRedirect to /search?tag=<encodedName> for encoded CJK tags", async () => {
    const redirect = await captureRedirect(encodeURIComponent("丝袜"));
    expect(redirect.message).toBe("NEXT_REDIRECT");
    expect(redirect.digest).toBe("NEXT_REDIRECT;replace;/search?tag=%E4%B8%9D%E8%A2%9C;308;");
  });

  it("properly URL-encodes special characters and decoded tag names", async () => {
    const rawCoser = await captureRedirect("Coser@星之迟迟");
    expect(rawCoser.digest).toBe(
      `NEXT_REDIRECT;replace;/search?tag=${encodeURIComponent("Coser@星之迟迟")};308;`
    );

    const encodedCoser = await captureRedirect(
      encodeURIComponent("Coser@星之迟迟")
    );
    expect(encodedCoser.digest).toBe(
      `NEXT_REDIRECT;replace;/search?tag=${encodeURIComponent("Coser@星之迟迟")};308;`
    );
  });

  it("handles literal percent characters and blank tag names safely", async () => {
    const percentRedirect = await captureRedirect("100%");
    expect(percentRedirect.digest).toBe(
      "NEXT_REDIRECT;replace;/search?tag=100%25;308;"
    );

    const blankRedirect = await captureRedirect("   ");
    expect(blankRedirect.digest).toBe("NEXT_REDIRECT;replace;/search;308;");
  });
});
