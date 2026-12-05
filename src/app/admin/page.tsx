import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AdminConsole from "@/components/AdminConsole";
import { normalizeAdminTab } from "@/lib/account-types";
import { resolveServerAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "管理后台",
  robots: { index: false, follow: false },
};

interface Props {
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function AdminPage({ searchParams }: Props) {
  const admin = await resolveServerAdmin();
  if (!admin || admin.role !== "admin") {
    notFound();
  }

  const params = await searchParams;
  const initialTab = normalizeAdminTab(params.tab);

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-3 sm:px-6 sm:pt-4">
      <AdminConsole initialUser={admin} initialTab={initialTab} />
    </div>
  );
}
