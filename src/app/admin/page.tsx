import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AdminConsole from "@/components/AdminConsole";
import {
  normalizeAdminGalleryFilter,
  normalizeAdminTab,
  normalizeAdminUserFilter,
} from "@/lib/account-types";
import { resolveServerAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "管理后台",
  robots: { index: false, follow: false },
};

interface Props {
  searchParams: Promise<{
    tab?: string | string[];
    filter?: string | string[];
  }>;
}

export default async function AdminPage({ searchParams }: Props) {
  const admin = await resolveServerAdmin();
  if (!admin || admin.role !== "admin") {
    notFound();
  }

  const params = await searchParams;
  const initialTab = normalizeAdminTab(params.tab);
  const initialUserFilter =
    initialTab === "members" ? normalizeAdminUserFilter(params.filter) : "all";
  const initialGalleryFilter =
    initialTab === "catalog"
      ? normalizeAdminGalleryFilter(params.filter)
      : "all";

  return (
    <div data-admin-shell="true" className="min-h-screen bg-background">
      <AdminConsole
        initialUser={admin}
        initialTab={initialTab}
        initialUserFilter={initialUserFilter}
        initialGalleryFilter={initialGalleryFilter}
      />
    </div>
  );
}
