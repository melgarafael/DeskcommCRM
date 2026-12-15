/**
 * O FECHO DO DIA do gasto de campanha — a varredura que o cron executa.
 *
 * Um dia por vez, UMA conta por organização (a `default_account_id` do
 * registro de leitura): o insights do dia vira linhas de
 * `meta_campaign_metrics` (migration 9719), uma por campanha que veicou —
 * e o upsert é idempotente: reabrir o mesmo dia atualiza o número, não
 * duplica (o índice único é `(organization_id, account_id, campaign_id, dia)`).
 *
 * ─── Por que o dia é ONTEM ────────────────────────────────────────────────
 *
 * O mesmo motivo do `periodoPadrao()` da rota de campanhas: o dia corrente
 * está incompleto e a plataforma ainda reprocessa atribuição dele por
 * horas. Gravar "hoje" às 04:50 gravaria um número parcial que nenhuma
 * releitura corrige por si mesma — a linha parcial viraria história. O
 * dia fechado é o número que a plataforma para de mover.
 *
 * O cron é diário; um dia perdido (instância parada) deixa um buraco na
 * linha e é o que a resposta diz (`gravadas: 0` sem falha), não algo que
 * esta varredura tenta adivinhar.
 *
 * ─── O que FALHA aqui é nomeado ──────────────────────────────────────────
 *
 * Nenhuma falha de uma organização derruba a varredura das demais: o
 * motivo cru na resposta e no log, e a rota decide se audita. Falha de
 * rede não é efeito — é a rodada que o operador vê e refaz.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { lerCredencialDeLeitura } from "../credenciais-de-leitura";
import { listarContas, lerInsights } from "./insights";
import { moedaDaConta, montarLinhasDeGasto } from "./gasto-de-campanha";

export type MotivoDaFalhaDoFecho =
  | "sem_conexao"
  | "cifra_indisponivel"
  | "sem_conta_padrao"
  | "token_invalido"
  | "permissao_insuficiente"
  | "limite_de_chamadas"
  | "campo_invalido"
  | "transitorio"
  | "escrita_recusada";

export interface ResultadoDoFecho {
  ok: boolean;
  /** Quantas linhas a rodada gravou (upsert: criada ou atualizada). */
  gravadas: number;
  contaId: string | null;
  moeda: string | null;
  motivo: MotivoDaFalhaDoFecho | null;
  detalhe: string | null;
}

/** O dia fechado, `YYYY-MM-DD` em UTC — ontem, ver o cabeçalho. */
export function diaFechado(ateAgoro: Date = new Date()): string {
  const ontem = new Date(ateAgoro.getTime() - 24 * 60 * 60 * 1000);
  return ontem.toISOString().slice(0, 10);
}

/**
 * Fecha o gasto de ONTEM para uma organização: lê o insights de campanha
 * da conta padrão e grava a linha. O `dia` entra como parâmetro para a
 * rota escolher o dia e o teste nomeá-lo — a varredura não inventa data.
 */
export async function fecharGastoDaOrganizacao(
  admin: SupabaseClient,
  organizationId: string,
  dia: string,
): Promise<ResultadoDoFecho> {
  const credencial = await lerCredencialDeLeitura(admin, organizationId, "meta_ads");
  if (!credencial.ok) {
    return {
      ok: false,
      gravadas: 0,
      contaId: null,
      moeda: null,
      motivo: credencial.motivo,
      detalhe: null,
    };
  }

  // Sem conta escolhida não há dia que fechar: inventar a "primeira"
  // faria a varredura gravar a conta errada quando o operador trocou o
  // padrão — e o dia perdido nunca volta. O registro da conta é que
  // decide.
  const contaId = credencial.credencial.contaPadrao;
  if (!contaId) {
    return {
      ok: false,
      gravadas: 0,
      contaId: null,
      moeda: null,
      motivo: "sem_conta_padrao",
      detalhe: null,
    };
  }

  const token = credencial.credencial.accessToken;

  // A moeda do gasto é a da CONTA, não a da organização: a conversão de
  // centavos tem fator diferente para cada uma, e a linha do banco precisa
  // da que a plataforma usou.
  const contas = await listarContas(token);
  if (!contas.ok) {
    return {
      ok: false,
      gravadas: 0,
      contaId,
      moeda: null,
      motivo: contas.falha,
      detalhe: contas.detalhe ?? null,
    };
  }
  const moeda = moedaDaConta(contas.dados, contaId);

  const insights = await lerInsights(token, contaId, dia, dia);
  if (!insights.ok) {
    return {
      ok: false,
      gravadas: 0,
      contaId,
      moeda,
      motivo: insights.falha,
      detalhe: insights.detalhe ?? null,
    };
  }

  const linhas = montarLinhasDeGasto(insights.dados, contaId, moeda).map((linha) => ({
    organization_id: organizationId,
    account_id: linha.contaId,
    campaign_id: linha.campanhaId,
    campaign_name: linha.nome,
    dia,
    spend_cents: linha.gastoCents,
    currency: linha.moeda,
    impressions: linha.impressoes,
    clicks: linha.cliques,
    results: linha.resultados,
    cost_per_result_cents: linha.custoPorResultadoCents,
    metrica_indicador: linha.metricaIndicador,
  }));

  if (linhas.length > 0) {
    const { error } = await admin
      .from("meta_campaign_metrics")
      .upsert(linhas, {
        onConflict: "organization_id,account_id,campaign_id,dia",
      });
    if (error) {
      logger.error("[ads.meta.fecho-do-gasto] upsert recuado", {
        organization_id: organizationId,
        dia,
        error: error.message,
      });
      return {
        ok: false,
        gravadas: 0,
        contaId,
        moeda,
        motivo: "escrita_recusada",
        detalhe: error.message,
      };
    }
  }

  return { ok: true, gravadas: linhas.length, contaId, moeda, motivo: null, detalhe: null };
}

/**
 * As organizações que têm leitura de Meta conectada — o universo da
 * varredura. Uma linha por `(organization_id, platform)` (índice único da
 * 0214), então `distinct` não muda nada; o filtro é que reduz.
 */
export async function organizacoesComLeituraDaMeta(admin: SupabaseClient): Promise<string[]> {
  const { data, error } = await admin
    .from("ad_insights_connections")
    .select("organization_id")
    .eq("platform", "meta_ads");
  if (error) {
    logger.error("[ads.meta.fecho-do-gasto] varredura de organizações falhou", {
      error: error.message,
    });
    return [];
  }
  return (data ?? [])
    .map((linha) => linha.organization_id)
    .filter((id): id is string => typeof id === "string");
}
