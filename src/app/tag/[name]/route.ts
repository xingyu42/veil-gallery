import { NextRequest, NextResponse } from "next/server";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ name: string }> }
) {
  const { name } = await context.params;
  const trimmed = safeDecode(name).trim();
  const target = trimmed
    ? `/search?tag=${encodeURIComponent(trimmed)}`
    : "/search";
  return new NextResponse(null, {
    status: 308,
    headers: {
      Location: target,
    },
  });
}
