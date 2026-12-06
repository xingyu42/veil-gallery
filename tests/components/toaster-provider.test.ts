import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    theme: "dark" as "dark" | "light",
    capturedProps: null as Record<string, unknown> | null,
  };
});

vi.mock("@/components/ThemeProvider", async () => {
  const s = await state;
  return {
    useTheme: () => ({
      theme: s.theme,
      toggle: () => {},
      setTheme: () => {},
    }),
  };
});

vi.mock("sonner", async () => {
  const s = await state;
  return {
    Toaster: (props: Record<string, unknown>) => {
      s.capturedProps = props;
      return createElement("section", {
        "data-mock-toaster": "true",
        "data-theme": String(props.theme ?? ""),
        "data-position": String(props.position ?? ""),
        "data-rich-colors": String(props.richColors),
        "aria-label": String(props.containerAriaLabel ?? ""),
        "aria-live": "polite",
      });
    },
  };
});

import ToasterProvider from "@/components/ToasterProvider";

const resolvedState = await state;

beforeEach(() => {
  resolvedState.theme = "dark";
  resolvedState.capturedProps = null;
});

describe("ToasterProvider (Zero-Tint global toast layer)", () => {
  it("binds ThemeProvider theme, enforces richColors={false}, bottom-right position, and neutral zero-shadow tokens", () => {
    const darkHtml = renderToStaticMarkup(createElement(ToasterProvider));
    expect(darkHtml).toContain('data-mock-toaster="true"');
    expect(darkHtml).toContain('data-theme="dark"');
    expect(darkHtml).toContain('data-position="bottom-right"');
    expect(darkHtml).toContain('data-rich-colors="false"');
    expect(darkHtml).toContain('aria-live="polite"');

    const props = resolvedState.capturedProps as {
      richColors?: boolean;
      position?: string;
      theme?: string;
      toastOptions?: {
        style?: Record<string, string>;
        classNames?: Record<string, string>;
      };
    };
    expect(props.richColors).toBe(false);
    expect(props.position).toBe("bottom-right");
    expect(props.theme).toBe("dark");
    expect(props.toastOptions?.style?.background).toBe("var(--surface)");
    expect(props.toastOptions?.style?.color).toBe("var(--foreground)");
    expect(props.toastOptions?.style?.border).toBe("1px solid var(--border)");
    expect(props.toastOptions?.style?.boxShadow).toBe("none");

    resolvedState.theme = "light";
    const lightHtml = renderToStaticMarkup(createElement(ToasterProvider));
    expect(lightHtml).toContain('data-theme="light"');
    expect(lightHtml).toContain('data-rich-colors="false"');
  });

  it("mounts ToasterProvider inside RootLayout ThemeProvider and locks flat zero-tint CSS overrides", () => {
    const layoutSrc = readFileSync(
      resolve(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    expect(layoutSrc).toContain("ToasterProvider");
    expect(layoutSrc).toContain("<ToasterProvider");

    const cssSrc = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(cssSrc).toContain(".veil-toast");
    expect(cssSrc).toContain("box-shadow: none");
  });
});
