/**
 * Designer de automações — a mesma automação da aba Webhooks › Automações,
 * montada como caixas ligadas, no formato do construtor de follow-up.
 *
 * Fase 1: convive com o editor em lista (a gaveta do `RuleEditor`). Os dois
 * gravam o MESMO corpo pela MESMA rota (`/api/v1/automation-rules`); o desenho
 * em si não é gravado (ver `lib/automation/desenho-da-regra.ts`).
 *
 * Porta: o botão "Montar no designer" e o atalho de cada cartão na aba
 * Automações. `[id]` é tela de detalhe, alcançada pela lista, como a do
 * follow-up — por isso não entra no menu.
 */
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";

import { DesignerDeAutomacao } from "./_components/DesignerDeAutomacao";
import { CanvasPageFrame } from "@/components/visual/CanvasPageFrame";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function DesignerDeAutomacaoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A mesma régua da tela Webhooks: só gerente ou administrador monta automação.
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  const canManage = !!activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  if (!canManage) redirect("/app/inbox");
  if (id !== "nova" && !UUID.test(id)) notFound();

  const sessaoIA = await assistenteHabilitado(activeOrg.orgId)
    ? { organizacao: activeOrg.orgId, usuario: user.id }
    : undefined;

  return (
    <CanvasPageFrame>
      <DesignerDeAutomacao sessaoIA={sessaoIA} id={id} />
    </CanvasPageFrame>
  );
}
