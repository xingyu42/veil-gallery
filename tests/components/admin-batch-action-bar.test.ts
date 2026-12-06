import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

const ready = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
});

import AdminBatchActionBar, {
  emitAdminBatchToast,
} from "@/components/AdminBatchActionBar";

await ready;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AdminBatchActionBar", () => {
  it("renders nothing when selectedCount is 0", () => {
    const html = renderToStaticMarkup(
      createElement(
        AdminBatchActionBar,
        {
          selectedCount: 0,
          totalCount: 24,
          onClear: () => {},
        },
        createElement("button", { type: "button" }, "批量屏蔽")
      )
    );
    expect(html).toBe("");
  });

  it("renders bottom-center flat zero-shadow floating bar with tabular-nums count, Shift hint, clear button, and actions", () => {
    const html = renderToStaticMarkup(
      createElement(
        AdminBatchActionBar,
        {
          selectedCount: 3,
          totalCount: 24,
          onClear: () => {},
        },
        createElement("button", { type: "button" }, "批量屏蔽")
      )
    );

    expect(html).toContain('data-batch-action-bar="true"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="批量操作栏"');
    expect(html).toContain("justify-center");
    expect(html).toContain("shadow-none");
    expect(html).toContain("border-border");
    expect(html).toContain("bg-surface");
    expect(html).not.toContain("bg-surface/");
    expect(html).not.toContain("backdrop-blur");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("已选");
    expect(html).toContain(">3<");
    expect(html).toContain(">24<");
    expect(html).toContain("按住 Shift 可区间连选");
    expect(html).toContain("清空选择");
    expect(html).toContain("批量屏蔽");
    expect(html).not.toMatch(/\bshadow-(?:sm|md|lg|xl|2xl)\b/);
  });

  it("shows progressText and disables clear button while busy", () => {
    const html = renderToStaticMarkup(
      createElement(
        AdminBatchActionBar,
        {
          selectedCount: 4,
          totalCount: 24,
          busy: true,
          progressText: "处理中 2 / 4",
          onClear: () => {},
        },
        createElement("button", { type: "button", disabled: true }, "批量屏蔽")
      )
    );

    expect(html).toContain("处理中 2 / 4");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>清空选择<\/button>/);
  });

  it("routes shared emitAdminBatchToast summaries to success, warning, or error toast tones", () => {
    emitAdminBatchToast("屏蔽图集", { succeeded: 3, failed: 0 });
    expect(toastMocks.success).toHaveBeenCalledTimes(1);

    emitAdminBatchToast("屏蔽图集", { succeeded: 2, failed: 1 });
    expect(toastMocks.warning).toHaveBeenCalledTimes(1);

    emitAdminBatchToast("屏蔽图集", { succeeded: 0, failed: 2 });
    expect(toastMocks.error).toHaveBeenCalledTimes(1);
  });
});
