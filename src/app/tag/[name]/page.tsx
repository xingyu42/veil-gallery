import { permanentRedirect } from "next/navigation";

interface Props {
  params: Promise<{ name: string }>;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default async function TagPage({ params }: Props) {
  const { name } = await params;
  const trimmed = safeDecode(name).trim();
  const target = trimmed ? `/search?tag=${encodeURIComponent(trimmed)}` : "/search";
  permanentRedirect(target);
}
