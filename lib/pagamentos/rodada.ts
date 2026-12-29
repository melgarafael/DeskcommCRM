/**
 * A CONFERÊNCIA PERIÓDICA (desenho §8.4): o que garante que um pagamento é visto
 * mesmo sem aviso nenhum. Resolve a criação sem resposta, encerra o que passou do
 * prazo, lembra quem está para vencer, relê o que está aberto e as encerradas recentes (cancelar não prova que o código já enviado morreu),
 * refaz o retrato da conta e tira do gateway o aviso de conta aposentada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";

import { avisoDeVencimento } from "./aviso-a-equipe";
import { avisarSobreCobranca, avisarSobreConta } from "./avisos";
import { cancelarCobranca } from "./cancelar";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, FalhaDaCobranca, type Cobranca } from "./cobranca";
import { CARENCIA_PARA_ADOTAR_MS, resolverCriando } from "./cobrar";
import { conferirCobranca } from "./conferir";
import { hojeNaEmpresa } from "./dia";
import { lembrarDaConta } from "./lembrete";
import { vencerSugestoes } from "./sugestao";
import { abrirConta, aposentarAviso, conferirConta, contasEmUso, nomeDaConta, type LinhaDaConta, type Prontidao } from "./conta";

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;
/** Depois de cancelada, por quanto tempo ainda se procura dinheiro nela. */
export const CARENCIA_DAS_CANCELADAS_MS = 30 * DIA;
/** Leituras por conta em cada rodada (a cada 10 min). Longe da cota do Asaas. */
export const LEITURAS_POR_RODADA = 40;
const IDADE_DA_PRONTIDAO_MS = 6 * HORA;

/** Quem acabou de receber a cobrança paga logo; a velha pode esperar. */
export function intervaloDaReleitura(c: Pick<Cobranca, "status" | "created_at">, agora: number): number {
  if (c.status === "cancelada" || c.status === "expirada") return DIA;
  return agora - Date.parse(c.created_at) < 2 * DIA ? 10 * MINUTO : 6 * HORA;
}
export const venceuAReleitura = (c: Pick<Cobranca, "status" | "created_at" | "conferida_em">, agora: number) =>
  c.conferida_em === null || agora - Date.parse(c.conferida_em) >= intervaloDaReleitura(c, agora);

export interface ResumoDaRodada {
  contas: number;
  lidas: number;
  mudaram: number;
  adotadas: number;
  vencidas: number;
  lembretes: number;
  avisos: number;
  aposentadas: number;
  falhas: number;
}

export async function rodadaDePagamentos(admin: SupabaseClient, requestId: string): Promise<ResumoDaRodada> {
  const resumo: ResumoDaRodada = { contas: 0, lidas: 0, mudaram: 0, adotadas: 0, vencidas: 0, lembretes: 0, avisos: 0, aposentadas: 0, falhas: 0 };
  try {
    resumo.vencidas += await vencerSugestoes(admin, requestId);
  } catch (e) {
    resumo.falhas++;
    logger.error("pagamentos.sugestoes_nao_vencidas", { erro: e instanceof Error ? e.message : "desconhecido" });
  }
  const ligado = new Map<string, boolean>();
  for (const conta of await contasEmUso(admin)) {
    const org = conta.organization_id;
    if (!ligado.has(org)) ligado.set(org, await moduloLigado(admin, "link_de_pagamento", org));
    if (!ligado.get(org)) continue;
    resumo.contas++;
    try {
      await daConta(admin, conta, requestId, resumo);
    } catch (e) {
      // Uma empresa com problema não para as outras.
      resumo.falhas++;
      logger.error("pagamentos.rodada_da_conta_falhou", { organization_id: org, conta_id: conta.id, erro: e instanceof Error ? e.message : "desconhecido" });
    }
  }
  return resumo;
}

async function daConta(admin: SupabaseClient, conta: LinhaDaConta, requestId: string, resumo: ResumoDaRodada): Promise<void> {
  const agora = Date.now();
  if (conta.is_active && (conta.prontidao_em === null || agora - Date.parse(conta.prontidao_em) >= IDADE_DA_PRONTIDAO_MS)) {
    const r = await conferirConta(admin, conta);
    if (r.lida && r.conta.prontidao && (await avisarSeQuebrou(admin, r.conta, conta.prontidao, r.conta.prontidao))) resumo.avisos++;
    conta = r.conta;
  }

  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", conta.organization_id)
    .eq("gateway_id", conta.id)
    .or(`status.in.(criando,pendente),and(status.in.(cancelada,expirada),provedor_ref.not.is.null,cancelada_em.gte.${new Date(agora - CARENCIA_DAS_CANCELADAS_MS).toISOString()})`)
    .order("conferida_em", { ascending: true, nullsFirst: true })
    .limit(200);
  if (error) throw new FalhaDaCobranca("cobranças abertas ilegíveis", error.code);
  const emAberto = (data ?? []) as unknown as Cobranca[];
  if (emAberto.length === 0) {
    if (!conta.is_active && (await aposentarAviso(admin, conta))) resumo.aposentadas++;
    return;
  }
  const aberta = abrirConta(conta);
  if (!aberta) {
    resumo.falhas++;
    return;
  }
  const hoje = await hojeNaEmpresa(admin, conta.organization_id);
  let leituras = 0;
  for (const c of emAberto) {
    if (leituras >= LEITURAS_POR_RODADA) break;
    if (c.status === "criando") {
      if (agora - Date.parse(c.created_at) < CARENCIA_PARA_ADOTAR_MS) continue;
      leituras++;
      if (await resolverCriando(admin, c, aberta, requestId)) resumo.adotadas++;
      continue;
    }
    if (c.status === "pendente" && c.valida_ate !== null && c.valida_ate < hoje) {
      leituras++;
      const r = await cancelarCobranca(admin, c, { userId: null, ator: { type: "webhook_source", id: "pagamentos" }, requestId }, "expirada");
      if (r.ok) {
        resumo.vencidas++;
        await avisarSobreCobranca(admin, r.cobranca.organization_id, r.cobranca.id, avisoDeVencimento(r.cobranca));
        continue;
      }
      if (r.motivo === "gateway_fora") {
        resumo.falhas++;
        return;
      }
      if (r.cobranca.status !== "pendente") {
        resumo.mudaram++;
        continue;
      }
    }
    if (!venceuAReleitura(c, agora)) continue;
    leituras++;
    const r = await conferirCobranca(admin, c, aberta, requestId);
    if (r.ok) {
      resumo.lidas++;
      if (r.mudou) resumo.mudaram++;
      continue;
    }
    // A chave não vale ou o gateway caiu: insistir nas outras só gastaria cota.
    resumo.falhas++;
    if (r.soEsta) continue;
    return;
  }
  resumo.lembretes += await lembrarDaConta(admin, aberta, hoje, requestId);
}

/** Avisa na passagem de "funciona" para "quebrou", não a cada rodada. */
async function avisarSeQuebrou(admin: SupabaseClient, conta: LinhaDaConta, antes: Prontidao | null, depois: Prontidao): Promise<boolean> {
  const quebrou = (item: "chave" | "aviso") => depois[item] === "falta" && antes?.[item] !== "falta";
  const valores = { conta: nomeDaConta(conta) };
  if (quebrou("chave")) {
    await avisarSobreConta(admin, conta.organization_id, {
      titulo: "A chave da conta {conta} parou de valer",
      corpo: "Não dá para criar cobranças, e os pagamentos não estão sendo conferidos. Abra Receber pagamentos e troque a chave: o que já foi cobrado volta a ser conferido sozinho.",
      valores,
      severity: "critical",
    });
    return true;
  }
  if (quebrou("aviso")) {
    await avisarSobreConta(admin, conta.organization_id, {
      titulo: "A conta {conta} parou de avisar os pagamentos",
      corpo: "Os pagamentos continuam sendo marcados, com alguns minutos de atraso. Abra Receber pagamentos e clique em Conferir agora para refazer o aviso.",
      valores,
    });
    return true;
  }
  return false;
}
