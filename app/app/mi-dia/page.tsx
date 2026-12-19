import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { carregarVistaDoInbox } from "@/app/actions/inbox/vistaDaPessoa";
import { VistaProvider } from "@/components/inbox/vista-context";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";

import { MiDiaClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Mi día" };

/**
 * MI DÍA (fork, dez/2026) — o que a pessoa precisa fazer HOJE, numa tela só:
 * tarefas do dia, clientes que responderam e conversas que estão por cair.
 *
 * Não cria dado nem regra: lê as mesmas rotas do Inbox e de Tarefas, já
 * filtradas pelo que a pessoa pode ver (RLS). A vista simples/completa é a
 * mesma do Inbox: a simples mostra Hoy e Respondieron; a completa, também Por caer.
 */
export default async function MiDiaPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  const { vista, empresa } = await carregarVistaDoInbox(activeOrg.interface_settings);
  return (
    <VistaProvider inicial={vista} empresa={empresa}>
      <MiDiaClient />
    </VistaProvider>
  );
}
