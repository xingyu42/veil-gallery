import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { getClientIp, requireJsonBody, verifySameOrigin } from "@/lib/auth-csrf";

function makePost(
  url: string,
  headers: Record<string, string> = {}
): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers,
  });
}

describe("auth-csrf", () => {
  it("allows same-origin Origin or Referer and handles reverse-proxy headers", () => {
    expect(
      verifySameOrigin(
        makePost("http://localhost:3000/api/auth/login", {
          origin: "http://localhost:3000",
        })
      )
    ).toBe(true);

    expect(
      verifySameOrigin(
        makePost("http://internal:3000/api/auth/login", {
          "x-forwarded-host": "veil.gallery, proxy.internal",
          "x-forwarded-proto": "https, http",
          origin: "https://veil.gallery:443",
        })
      )
    ).toBe(true);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/logout", {
          host: "veil.gallery",
          referer: "https://veil.gallery/me?tab=settings",
        })
      )
    ).toBe(true);
  });

  it("rejects missing, opaque, malformed, or cross-origin Origin/Referer", () => {
    expect(
      verifySameOrigin(makePost("https://veil.gallery/api/auth/login"))
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/login", {
          origin: "null",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/login", {
          origin: "https://evil.example",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/login", {
          "x-forwarded-proto": "https",
          host: "veil.gallery",
          origin: "http://veil.gallery",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("http://localhost:3000/api/auth/login", {
          origin: "http://localhost:3001",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/login", {
          referer: "https://evil.example/veil.gallery",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://veil.gallery/api/auth/login", {
          origin: "not a url",
        })
      )
    ).toBe(false);
  });

  it("checks Content-Type for application/json strictly", () => {
    expect(
      requireJsonBody(
        makePost("http://localhost:3000/api/auth/login", {
          "content-type": "application/json",
        })
      )
    ).toBe(true);
    expect(
      requireJsonBody(
        makePost("http://localhost:3000/api/auth/login", {
          "content-type": "Application/JSON; charset=utf-8",
        })
      )
    ).toBe(true);

    expect(
      requireJsonBody(makePost("http://localhost:3000/api/auth/login"))
    ).toBe(false);
    expect(
      requireJsonBody(
        makePost("http://localhost:3000/api/auth/login", {
          "content-type": "application/x-www-form-urlencoded",
        })
      )
    ).toBe(false);
    expect(
      requireJsonBody(
        makePost("http://localhost:3000/api/auth/login", {
          "content-type": "text/plain",
        })
      )
    ).toBe(false);
    expect(
      requireJsonBody(
        makePost("http://localhost:3000/api/auth/login", {
          "content-type": "application/json-patch",
        })
      )
    ).toBe(false);
  });

  it("extracts client IP from x-forwarded-for, x-real-ip, or falls back to unknown", () => {
    expect(
      getClientIp(
        makePost("http://localhost:3000/api/auth/login", {
          "x-forwarded-for": "203.0.113.5, 10.0.0.1",
          "x-real-ip": "198.51.100.2",
        })
      )
    ).toBe("203.0.113.5");

    expect(
      getClientIp(
        makePost("http://localhost:3000/api/auth/login", {
          "x-real-ip": "198.51.100.2",
        })
      )
    ).toBe("198.51.100.2");

    expect(getClientIp(makePost("http://localhost:3000/api/auth/login"))).toBe(
      "unknown"
    );
  });
});
