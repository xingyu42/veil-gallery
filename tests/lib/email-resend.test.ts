import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EmailDeliveryError,
  generateSixDigitCode,
  hashVerificationCode,
  sendVerificationCodeEmail,
  verifyVerificationCodeHash,
} from "@/lib/email-resend";

const ORIGINAL_ENV = {
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
  RESEND_TIMEOUT_MS: process.env.RESEND_TIMEOUT_MS,
};

beforeEach(() => {
  vi.restoreAllMocks();
  process.env.RESEND_API_KEY = "re_test_secret_key_12345";
  process.env.EMAIL_FROM = "Veil Gallery <noreply@mail.example.com>";
  delete process.env.RESEND_TIMEOUT_MS;
});

afterEach(() => {
  if (ORIGINAL_ENV.RESEND_API_KEY === undefined) {
    delete process.env.RESEND_API_KEY;
  } else {
    process.env.RESEND_API_KEY = ORIGINAL_ENV.RESEND_API_KEY;
  }
  if (ORIGINAL_ENV.EMAIL_FROM === undefined) {
    delete process.env.EMAIL_FROM;
  } else {
    process.env.EMAIL_FROM = ORIGINAL_ENV.EMAIL_FROM;
  }
  if (ORIGINAL_ENV.RESEND_TIMEOUT_MS === undefined) {
    delete process.env.RESEND_TIMEOUT_MS;
  } else {
    process.env.RESEND_TIMEOUT_MS = ORIGINAL_ENV.RESEND_TIMEOUT_MS;
  }
});

describe("email-resend verification code crypto", () => {
  it("generates zero-padded 6-digit numeric codes", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const code = generateSixDigitCode();
      expect(code).toMatch(/^\d{6}$/);
      codes.add(code);
    }
    expect(codes.size).toBeGreaterThan(10);
  });

  it("hashes 6-digit codes with a per-row 16-byte random salt and verifies in constant time", () => {
    const code = "042719";
    const hashA = hashVerificationCode(code);
    const hashB = hashVerificationCode(code);

    expect(hashA).toMatch(/^hmac-sha256\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(hashB).toMatch(/^hmac-sha256\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);

    expect(verifyVerificationCodeHash(code, hashA)).toBe(true);
    expect(verifyVerificationCodeHash(code, hashB)).toBe(true);
    expect(verifyVerificationCodeHash("042718", hashA)).toBe(false);
    expect(verifyVerificationCodeHash(" 042719 ", hashA)).toBe(false);
    expect(verifyVerificationCodeHash("", hashA)).toBe(false);
    expect(verifyVerificationCodeHash(code, "")).toBe(false);
    expect(verifyVerificationCodeHash(code, "hmac-sha256$zz$aa")).toBe(false);
  });
});

describe("sendVerificationCodeEmail", () => {
  it("posts neutral plain-text email via Resend native fetch with 8s timeout signal and zero links/HTML", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_123" }), { status: 200 }));
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    await sendVerificationCodeEmail({
      to: "user@qq.com",
      purpose: "bind_email",
      code: "123456",
      expiresMinutes: 10,
    });

    expect(timeoutSpy).toHaveBeenCalledWith(8000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: "Bearer re_test_secret_key_12345",
      "Content-Type": "application/json",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(payload.from).toBe("Veil Gallery <noreply@mail.example.com>");
    expect(payload.to).toEqual(["user@qq.com"]);
    expect(payload.subject).toBe("Veil Gallery 验证码");
    expect(payload.html).toBeUndefined();
    expect(String(payload.text)).toContain("123456");
    expect(String(payload.text)).toContain("10 分钟");
    expect(String(payload.text)).not.toMatch(/https?:\/\//i);
    expect(String(payload.text)).not.toMatch(/<img|<a\s/i);
  });

  it("supports reset_password copy and configurable timeout via RESEND_TIMEOUT_MS", async () => {
    process.env.RESEND_TIMEOUT_MS = "4500";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: "em_456" }), { status: 202 }));
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    await sendVerificationCodeEmail({
      to: "member@163.com",
      purpose: "reset_password",
      code: "654321",
      expiresMinutes: 15,
    });

    expect(timeoutSpy).toHaveBeenCalledWith(4500);
    const payload = JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body)) as {
      text: string;
    };
    expect(payload.text).toContain("654321");
    expect(payload.text).toContain("15 分钟");
    expect(payload.text).toContain("重置");
  });

  it("throws safe EmailDeliveryError without leaking RESEND_API_KEY on missing env, non-2xx, or network timeout", async () => {
    const errLogSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    delete process.env.RESEND_API_KEY;
    await expect(
      sendVerificationCodeEmail({
        to: "a@gmail.com",
        purpose: "bind_email",
        code: "111222",
        expiresMinutes: 10,
      })
    ).rejects.toBeInstanceOf(EmailDeliveryError);

    process.env.RESEND_API_KEY = "re_test_secret_key_12345";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: "Bad key re_test_secret_key_12345",
        }),
        { status: 401 }
      )
    );

    const non2xxPromise = sendVerificationCodeEmail({
      to: "a@gmail.com",
      purpose: "bind_email",
      code: "111222",
      expiresMinutes: 10,
    });
    await expect(non2xxPromise).rejects.toBeInstanceOf(EmailDeliveryError);
    await expect(non2xxPromise).rejects.toMatchObject({
      message: expect.not.stringContaining("re_test_secret_key_12345"),
    });

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error("network timeout for re_test_secret_key_12345")
    );
    await expect(
      sendVerificationCodeEmail({
        to: "a@gmail.com",
        purpose: "reset_password",
        code: "111222",
        expiresMinutes: 15,
      })
    ).rejects.toBeInstanceOf(EmailDeliveryError);

    for (const call of errLogSpy.mock.calls) {
      expect(call.join(" ")).not.toContain("re_test_secret_key_12345");
    }
    errLogSpy.mockRestore();
  });
});
