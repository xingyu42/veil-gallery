import type { Metadata } from "next";
import MeClient from "@/components/MeClient";
import { normalizeMeTab } from "@/lib/account-types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "个人中心",
};

interface Props {
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function MePage({ searchParams }: Props) {
  const params = await searchParams;
  const initialTab = normalizeMeTab(params.tab);

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-3 sm:px-6 sm:pt-4">
      <MeClient initialTab={initialTab} />
    </div>
  );
}
