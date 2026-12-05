import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-32 text-center">
      <h1 className="text-5xl font-semibold tracking-tight tabular-nums text-foreground sm:text-6xl">
        404
      </h1>
      <p className="mt-4 text-sm text-muted">页面或图集不存在</p>
      <Link
        href="/"
        className="mt-8 inline-flex items-center rounded-full bg-accent px-6 py-2.5 text-sm font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
      >
        返回首页
      </Link>
    </div>
  );
}
