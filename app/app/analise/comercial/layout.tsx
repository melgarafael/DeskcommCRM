/**
 * Com a capacidade "painel_comercial" desligada na organização, o painel não
 * existe para ela — 404, como Propostas (`app/app/proposals/layout.tsx`).
 */
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { painelLigado } from "@/lib/painel-comercial/porta";

export default async function PainelComercialLayout({ children }: { children: ReactNode }) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(await painelLigado(activeOrg.orgId))) notFound();
  return <>{children}</>;
}
