import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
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

  it("trusts browser Fetch Metadata Sec-Fetch-Site for reverse-proxied origins while blocking cross-site requests", () => {
    expect(
      verifySameOrigin(
        makePost("https://gallery.zelvant.xyz/api/auth/login", {
          host: "gallery.zelvant.xyz",
          "x-forwarded-host": "gallery.zelvant.xyz",
          "x-forwarded-proto": "https",
          origin: "https://mirror-cdn.example.com",
          "sec-fetch-site": "same-origin",
        })
      )
    ).toBe(true);

    expect(
      verifySameOrigin(
        makePost("https://gallery.zelvant.xyz/api/auth/login", {
          host: "gallery.zelvant.xyz",
          origin: "https://gallery.zelvant.xyz",
          "sec-fetch-site": "cross-site",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://gallery.zelvant.xyz/api/auth/login", {
          host: "gallery.zelvant.xyz",
          origin: "https://sub.zelvant.xyz",
          "sec-fetch-site": "same-site",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://gallery.zelvant.xyz/api/auth/login", {
          host: "gallery.zelvant.xyz",
          origin: "null",
          "sec-fetch-site": "same-origin",
        })
      )
    ).toBe(false);

    expect(
      verifySameOrigin(
        makePost("https://gallery.zelvant.xyz/api/auth/login", {
          host: "gallery.zelvant.xyz",
          "sec-fetch-site": "none",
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

  describe("getClientIp trusted proxy extraction", () => {
    const ORIGINAL_ENV = {
      VERCEL: process.env.VERCEL,
      TRUST_PROXY: process.env.TRUST_PROXY,
      TRUST_PROXY_HOPS: process.env.TRUST_PROXY_HOPS,
    };

    afterEach(() => {
      for (const key of ["VERCEL", "TRUST_PROXY", "TRUST_PROXY_HOPS"] as const) {
        if (ORIGINAL_ENV[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = ORIGINAL_ENV[key];
        }
      }
    });

    it("prefers valid x-real-ip and falls back to rightmost valid x-forwarded-for in default mode", () => {
      delete process.env.VERCEL;
      delete process.env.TRUST_PROXY;
      delete process.env.TRUST_PROXY_HOPS;

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 203.0.113.5",
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("198.51.100.2");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 203.0.113.5:54321",
          })
        )
      ).toBe("203.0.113.5");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "spoofed-value, [2001:db8::1]:443, not-an-ip",
          })
        )
      ).toBe("2001:db8::1");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-real-ip": "not-an-ip",
            "x-forwarded-for": "evil;drop table, 999.999.999.999",
          })
        )
      ).toBe("unknown");

      expect(getClientIp(makePost("http://localhost:3000/api/auth/login"))).toBe(
        "unknown"
      );
    });

    it("uses platform headers on Vercel (VERCEL=1 or TRUST_PROXY=vercel)", () => {
      delete process.env.TRUST_PROXY;
      delete process.env.TRUST_PROXY_HOPS;
      process.env.VERCEL = "1";

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 10.0.0.1",
            "x-real-ip": "198.51.100.2",
            "x-vercel-forwarded-for": "203.0.113.9",
          })
        )
      ).toBe("203.0.113.9");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 10.0.0.1",
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("198.51.100.2");

      delete process.env.VERCEL;
      process.env.TRUST_PROXY = "vercel";
      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 203.0.113.44",
          })
        )
      ).toBe("203.0.113.44");
    });

    it("uses cf-connecting-ip when TRUST_PROXY=cloudflare and ignores spoofed headers", () => {
      delete process.env.VERCEL;
      delete process.env.TRUST_PROXY_HOPS;
      process.env.TRUST_PROXY = "cloudflare";

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "cf-connecting-ip": "203.0.113.77",
            "x-forwarded-for": "1.1.1.1",
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("203.0.113.77");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1",
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("unknown");
    });

    it("counts from right when TRUST_PROXY_HOPS=N is configured", () => {
      delete process.env.VERCEL;
      delete process.env.TRUST_PROXY;
      process.env.TRUST_PROXY_HOPS = "2";

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "1.1.1.1, 203.0.113.10, 10.0.0.5",
            "x-real-ip": "198.51.100.2",
          })
        )
      ).toBe("203.0.113.10");

      expect(
        getClientIp(
          makePost("http://localhost:3000/api/auth/login", {
            "x-forwarded-for": "bogus, 203.0.113.11, 10.0.0.5",
          })
        )
      ).toBe("203.0.113.11");
    });

    it("ignores all proxy headers when TRUST_PROXY is none or false", () => {
      delete process.env.VERCEL;
      delete process.env.TRUST_PROXY_HOPS;

      for (const mode of ["none", "false"]) {
        process.env.TRUST_PROXY = mode;
        expect(
          getClientIp(
            makePost("http://localhost:3000/api/auth/login", {
              "x-vercel-forwarded-for": "203.0.113.9",
              "cf-connecting-ip": "203.0.113.77",
              "x-real-ip": "198.51.100.2",
              "x-forwarded-for": "203.0.113.5",
            })
          )
        ).toBe("unknown");
      }
    });
  });
});
