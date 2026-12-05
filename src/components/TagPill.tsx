import Link from "next/link";

interface Props {
  name: string;
  count?: number;
  href?: string;
}

export default function TagPill({ name, count, href }: Props) {
  const target = href || `/search?tag=${encodeURIComponent(name)}`;
  return (
    <Link
      href={target}
      className="inline-flex items-center gap-1.5 rounded-md bg-surface px-2.5 py-1 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
    >
      <span>#{name}</span>
      {typeof count === "number" && (
        <span className="tabular-nums text-[11px] text-subtle">{count}</span>
      )}
    </Link>
  );
}
