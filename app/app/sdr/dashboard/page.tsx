import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { DashboardClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dashboard SDR" };

export default async function SdrDashboardPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const isManager = ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  return (
    <div className="flex h-full flex-col gap-6 md:p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard de Prospeccao</h1>
        <p className="text-sm text-muted-foreground">
          Metricas de desempenho e metas do time de SDR.
        </p>
      </header>
      <DashboardClient isManager={isManager} userId={user.id} />
    </div>
  );
}
