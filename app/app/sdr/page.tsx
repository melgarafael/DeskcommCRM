import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { SdrExecucao } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Execucao SDR" };

export default async function SdrPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  return <SdrExecucao />;
}
