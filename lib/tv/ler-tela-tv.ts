/**
 * A LEITURA DO «MODO TV» DO DESEMPENHO — ranking do mês e faixa «Hoje».
 *
 * ─── O que NÃO mora aqui ───────────────────────────────────────────────────
 *
 * A meta do mês por loja NÃO é lida neste arquivo. Ela vem do Desempenho
 * (`lib/metrics/metas-do-mes.ts`, a mesma função de GET /api/v1/metrics/metas,
 * com `agruparMetasPorLoja` e `projetarFimDaJanela`) para a TV e o painel
 * «Meta do mês» nunca mostrarem números diferentes na mesma hora (#6429, A').
 * Antes desta fatia a TV tinha a própria leitura de `crm_metas`, setores e
 * negócios e uma projeção própria (`vendido ÷ dias corridos`); foi removida.
 *
 * ─── Isolamento ────────────────────────────────────────────────────────────
 *
 * A organização vem SEMPRE da sessão (quem chama passa o `orgId` resolvido por
 * `resolveActiveOrg`), nunca de query string. E TUDO é filtrado por
 * `.eq("organization_id", orgId)`: o client é o da sessão, mas a RLS não pode
 * ser a única cerca — relatórios e métricas deste repo também escrevem o
 * filtro à mão, e o teste de isolamento deste módulo falha se ele sumir.
 *
 * ─── Guarda de leitura ─────────────────────────────────────────────────────
 *
 * Aceita os papeis humanos de leitura (inclusive «Somente leitura»/viewer) e
 * recusa papel desconhecido ou `ai_operator` ANTES de qualquer consulta. Não é
 * um gate de escrita: o modo TV não tem nenhuma ação.
 *
 * ─── Fontes ────────────────────────────────────────────────────────────────
 *
 *   - ranking: negócios ganhos (`crm_leads` status won, `closed_at` na janela
 *     do mês), por responsável;
 *   - «Hoje»: leads novos (`crm_leads.created_at`), passados pela IA
 *     (`passagens_de_atendimento.criado_em`), visitas (`calendar_appointments`
 *     de tipo com categoria `visita`), propostas enviadas
 *     (`crm_proposals.sent_at`) e vendas (ganhos com `closed_at` no dia).
 *
 * Fica para as fatias seguintes, de propósito e declarado: leads quentes com
 * alarme, negócios parados > 2 dias, vez da roleta e pausa na roleta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type Role } from "@/lib/auth/types";
import { dataNoFuso, fusoDoRelatorio, inicioDoDia, janelaDoRelatorio, proximoDia } from "@/lib/relatorios/janela";
import { lerPaginado } from "@/lib/supabase/pagina";
import {
  contarVendasNoDia,
  montarRankingDoMes,
  podeLerTelaTv,
  type NegocioGanhoBruto,
  type TelaTvDados,
} from "./resumo-tela-tv";

export type FalhaDaTelaTv = "sem_permissao" | "leitura_falhou";

export type ResultadoDaTelaTv =
  | { ok: true; tela: TelaTvDados }
  | { ok: false; motivo: FalhaDaTelaTv; mensagem?: string };

function textoDeErro(erro: { message?: string } | null | undefined): string {
  return erro?.message ?? "erro desconhecido";
}

export async function lerTelaTv(entrada: {
  db: SupabaseClient;
  orgId: string;
  role: string | null | undefined;
  fuso: string | null | undefined;
  moeda: string | null | undefined;
  agora?: Date;
  nomesDaEquipe?: (ids: string[]) => Promise<Map<string, string | null>>;
}): Promise<ResultadoDaTelaTv> {
  const { db, orgId, role } = entrada;

  // A guarda de leitura vem antes de qualquer ida ao banco. Papel que não é
  // humano (ou ausente) não ganha uma resposta vazia: é recusa declarada.
  if (!podeLerTelaTv(role)) {
    return { ok: false, motivo: "sem_permissao" };
  }

  const agora = entrada.agora ?? new Date();
  const fuso = fusoDoRelatorio(entrada.fuso);
  const dia = dataNoFuso(agora, fuso);
  const mes = dia.slice(0, 7);
  const periodo = `${mes}-01`;
  const janela = janelaDoRelatorio(periodo, dia, fuso);
  const janelaDoDia = {
    from: inicioDoDia(dia, fuso).toISOString(),
    to: inicioDoDia(proximoDia(dia), fuso).toISOString(),
  };
  const moeda = (entrada.moeda?.trim() || "BRL").toUpperCase();

  // ─── 1. Negócios ganhos do mês, paginados (o mês inteiro, não uma página) ─
  const leitura = await lerPaginado<NegocioGanhoBruto>((inicio, fim, contar) =>
    db
      .from("crm_leads")
      .select("id, status, closed_at, owner_user_id, value_cents, currency", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId)
      .eq("status", "won")
      .gte("closed_at", janela.from)
      .lt("closed_at", janela.to)
      .order("closed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(inicio, fim) as unknown as PromiseLike<{
      data: NegocioGanhoBruto[] | null;
      error: { message: string } | null;
      count: number | null;
    }>,
  );
  if (leitura.erro) {
    return { ok: false, motivo: "leitura_falhou", mensagem: `crm_leads: ${leitura.erro}` };
  }
  const negocios = leitura.linhas;

  // ─── 2. Faixa «Hoje» ─────────────────────────────────────────────────────
  const [leadsNovosQ, passagensQ, propostasQ, visitasTiposQ] = await Promise.all([
    db
      .from("crm_leads")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .gte("created_at", janelaDoDia.from)
      .lt("created_at", janelaDoDia.to),
    db
      .from("passagens_de_atendimento")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .gte("criado_em", janelaDoDia.from)
      .lt("criado_em", janelaDoDia.to),
    db
      .from("crm_proposals")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .gte("sent_at", janelaDoDia.from)
      .lt("sent_at", janelaDoDia.to),
    db
      .from("calendar_event_types")
      .select("id")
      .eq("organization_id", orgId)
      .eq("category", "visita"),
  ]);
  if (leadsNovosQ.error || passagensQ.error || propostasQ.error || visitasTiposQ.error) {
    return {
      ok: false,
      motivo: "leitura_falhou",
      mensagem: `hoje: ${textoDeErro(leadsNovosQ.error ?? passagensQ.error ?? propostasQ.error ?? visitasTiposQ.error)}`,
    };
  }
  const idsDeVisita = ((visitasTiposQ.data ?? []) as Array<{ id: string }>)
    .map((t) => t.id)
    .filter((id) => typeof id === "string" && id !== "");
  let visitas = 0;
  if (idsDeVisita.length > 0) {
    const visitasQ = await db
      .from("calendar_appointments")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .in("event_type_id", idsDeVisita)
      .gte("starts_at", janelaDoDia.from)
      .lt("starts_at", janelaDoDia.to)
      .is("cancelled_at", null);
    if (visitasQ.error) {
      return { ok: false, motivo: "leitura_falhou", mensagem: `visitas: ${textoDeErro(visitasQ.error)}` };
    }
    visitas = visitasQ.count ?? 0;
  }

  // ─── 3. Nomes dos responsáveis do ranking ────────────────────────────────
  const idsDeVendedores = [
    ...new Set(
      negocios
        .map((n) => n.owner_user_id)
        .filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ];
  let nomes = new Map<string, string | null>();
  if (idsDeVendedores.length > 0 && entrada.nomesDaEquipe) {
    try {
      nomes = await entrada.nomesDaEquipe(idsDeVendedores);
    } catch {
      // Nome é cortesia, o número é a verdade: degrada para o rótulo genérico.
      nomes = new Map();
    }
  }

  return {
    ok: true,
    tela: {
      periodo,
      dia,
      fuso,
      gerado_em: agora.toISOString(),
      moeda,
      ranking: montarRankingDoMes({ negocios, janela, moeda, nomes }),
      hoje: {
        leads_novos: leadsNovosQ.count ?? 0,
        passados_pela_ia: passagensQ.count ?? 0,
        visitas,
        propostas: propostasQ.count ?? 0,
        vendas: contarVendasNoDia(negocios, janelaDoDia),
      },
      truncado: leitura.truncado,
    },
  };
}

/** Só o tipo do papel, reexportado para quem já importa o leitor. */
export type { Role };
