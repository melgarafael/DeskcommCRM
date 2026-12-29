/**
 * O PAGAMENTO VIRA VENDA REGISTRADA (desenho §12): é dela que o painel de vendas e
 * o valor do negócio saem. A venda nasce com o id da cobrança, então repetir não
 * duplica e o estorno sabe qual desfazer. Conta de teste não vira venda.
 *
 * Só quem venceu o compare-and-set chama. Nunca lança: o pagamento já está gravado, e a
 * gravação que falha vira aviso à equipe.
 * ponytail: processo que cai entre o pagamento e a venda não avisa. Refazer sozinho
 * ressuscitaria a venda que alguém apagou; se aparecer, a cobrança ganha um carimbo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import { avisarSobreCobranca } from "./avisos";
import type { Cobranca } from "./cobranca";
import { hojeNaEmpresa } from "./dia";

const TABELA = "vendas_registradas";

const auditar = (action: "venda.registrada" | "venda.apagada", c: Cobranca, requestId: string, valor: number) =>
  audit({
    action,
    actorUserId: null,
    organizationId: c.organization_id,
    bypassedRls: true,
    resourceType: "venda_registrada",
    resourceId: c.id,
    requestId,
    metadata: { actor_type: "system", recebimento_id: c.id, lead_id: c.lead_id, valor_cents: valor },
  });

/** Antes de fechar o negócio: o ganho já conta com o valor certo. */
export async function registrarVendaDaCobranca(admin: SupabaseClient, c: Cobranca, requestId: string): Promise<void> {
  if (c.conta?.mode === "teste" || (c.lead_id === null && c.contact_id === null)) return;
  try {
    const valor = Number(c.valor_pago_cents ?? c.valor_cents);
    const { error } = await admin.from(TABELA).insert({
      id: c.id,
      organization_id: c.organization_id,
      lead_id: c.lead_id,
      contact_id: c.contact_id,
      valor_cents: valor,
      currency: c.moeda,
      data: await hojeNaEmpresa(admin, c.organization_id),
      created_by: c.criado_por_user_id,
    });
    if (error?.code === "23505") return;
    if (error) throw new Error(error.code ?? "sem_codigo");
    await auditar("venda.registrada", c, requestId, valor);
  } catch (e) {
    logger.error("pagamentos.venda_nao_registrada", { organization_id: c.organization_id, cobranca_id: c.id, erro: e instanceof Error ? e.message : "desconhecido" });
    await avisarSobreCobranca(admin, c.organization_id, c.id, {
      titulo: "Um pagamento recebido não entrou nas vendas",
      corpo: "O pagamento está certo, mas a venda não foi registrada. Registre a venda à mão para ela contar no painel e nas metas.",
    });
  }
}

/** Devolução inteira: a venda some do painel. O negócio não reabre. */
export async function desfazerVendaDaCobranca(admin: SupabaseClient, c: Cobranca, requestId: string): Promise<void> {
  const { data, error } = await admin.from(TABELA).delete().eq("organization_id", c.organization_id).eq("id", c.id).select("valor_cents").maybeSingle();
  if (error) {
    logger.error("pagamentos.venda_nao_desfeita", { organization_id: c.organization_id, cobranca_id: c.id, codigo: error.code ?? null });
    await avisarSobreCobranca(admin, c.organization_id, c.id, {
      titulo: "Um pagamento devolvido continua nas vendas",
      corpo: "O dinheiro voltou para o cliente, mas a venda não foi desfeita. Apague a venda à mão para ela sair do painel e das metas.",
    });
  } else if (data) await auditar("venda.apagada", c, requestId, Number((data as { valor_cents: number | string }).valor_cents));
}

/** A cobrança paga ganhou um negócio depois: a venda dela passa a contar nele. */
export async function ligarVendaAoNegocio(admin: SupabaseClient, c: Cobranca): Promise<void> {
  const { error } = await admin.from(TABELA).update({ lead_id: c.lead_id }).eq("organization_id", c.organization_id).eq("id", c.id).is("lead_id", null);
  if (error) logger.error("pagamentos.venda_nao_ligada", { organization_id: c.organization_id, cobranca_id: c.id, codigo: error.code ?? null });
}
