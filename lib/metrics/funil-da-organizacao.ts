/**
 * O RELATÓRIO DO FUNIL DE UMA ORGANIZAÇÃO — as leituras e a montagem, num lugar só.
 *
 * Dois chamadores: a rota `GET /api/v1/metrics/funil` (sessão ou token de
 * servidor) e a ferramenta `crm_get_funnel_report` do servidor MCP
 * (`lib/mcp/tools/relatorios.ts`). A conta continua em `./funil`
 * (`montarRelatorioDeFunil`); aqui mora o que as duas portas repetiriam: o que
 * se lê, com que janela, e como as linhas viram a entrada da conta. Duas
 * montagens da mesma pergunta divergem no primeiro ajuste.
 *
 * QUEM CHAMA RESOLVE A ORGANIZAÇÃO E A JANELA. `organizationId` vem da sessão
 * ou da linha do token, nunca de argumento de quem pede, e TODA leitura abaixo
 * filtra por ele: o cliente pode ser o de serviço, que ignora a RLS.
 *
 * `pipelineId` recorta UM funil (só a ferramenta usa; a rota não tem esse
 * filtro). O funil é conferido ANTES das leituras, dentro da organização: um
 * id de outra empresa e um id que não existe dão a mesma resposta,
 * `funil_nao_encontrado`. `crm_lead_activities` não tem coluna de funil, então
 * as passagens são lidas da organização inteira e recortadas aqui pelas etapas
 * do funil; o teto de leitura (`truncado`) continua sendo o da organização.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { apenasComerciais } from "@/lib/leads/elegibilidade-comercial";
import { MOTIVO_DA_TRANSFERENCIA, saiuPorTrocaDeFunil } from "@/lib/leads/motivo-da-perda";
import {
  type AtividadeDeEtapa,
  type EtapaReferencia,
  type FunilReferencia,
  type LeadDaJanela,
  montarRelatorioDeFunil,
  type RelatorioDeFunil,
} from "@/lib/metrics/funil";
import { moedaDaOrganizacao } from "@/lib/metrics/moeda-da-organizacao";
import {
  ehIdaParaOutroFunil,
  CHAVE_DO_ATENDIMENTO,
  TIPOS_DE_PASSAGEM,
} from "@/lib/metrics/passagem-de-etapa";
import { separarValoresDoPeriodo, type ValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

/** A janela de quem não informa período: os últimos 30 dias até agora. */
export const JANELA_PADRAO_DO_FUNIL_MS = 30 * 24 * 60 * 60 * 1000;

export type FunilDaOrganizacao = RelatorioDeFunil & {
  contra_metrica: unknown;
  truncado: boolean;
  valores_do_periodo: ValoresDoPeriodo;
};

/**
 * Os negócios comerciais CRIADOS na janela e, deles, os que estão ganhos AGORA,
 * no total e por funil, sem o card de saída de uma troca de funil. É a base da
 * taxa do funil inteiro que a ferramenta devolve (`taxa_do_funil`).
 */
export interface CriadosNaJanela {
  criados: number;
  ganhos: number;
  /** Só os funis com negócio criado na janela, por nome. */
  porFunil: Array<{ pipeline_id: string; funil: string; criados: number; ganhos: number }>;
  /** A leitura de criados parou no teto: o que foi contado são os mais recentes, não a janela. */
  truncado: boolean;
}

export type ResultadoDoFunil =
  | {
      ok: true;
      relatorio: FunilDaOrganizacao;
      funil: { id: string; rotulo: string } | null;
      /**
       * A mensagem do banco quando a contra-métrica falhou. Fica FORA de
       * `relatorio` (o corpo da rota não muda): é para quem chama decidir o que
       * mostra e o que só registra.
       */
      erroDaContraMetrica: string | null;
      /** Também FORA de `relatorio`: a rota não devolve, e o corpo dela não muda. */
      criadosNaJanela: CriadosNaJanela;
    }
  | { ok: false; motivo: "leitura"; erro: string }
  | { ok: false; motivo: "funil_nao_encontrado" };

interface AtividadeCrua {
  lead_id: string;
  payload: unknown;
  performed_at: string;
}

interface LeadCru {
  id: string;
  pipeline_id: string;
  stage_id: string;
  status: string;
  source: string;
  value_cents: number | null;
  currency: string | null;
  created_at: string;
  closed_at: string | null;
  /** A mensalidade do negócio (fatia 1 da #3602) — a segunda parcela do período. */
  recurring_value_cents: number | null;
  recurring_period: string | null;
  /** #4191 — classificação não comercial; `null` é o estado comercial. */
  nao_comercial_em: string | null;
  /** Os dois só para reconhecer o card de saída de uma troca de funil (fora de `origem` e de criados); não vão para o relatório. */
  lost_reason: string | null;
  /** O id do card de destino. Só a chave: `source_metadata` inteiro pesa e não é lido aqui. */
  levado_para: string | null;
}

const COLUNAS_DO_LEAD =
  "id, pipeline_id, stage_id, status, source, value_cents, currency, created_at, closed_at, recurring_value_cents, recurring_period, nao_comercial_em, lost_reason, levado_para:source_metadata->movido_para->>lead_id";

/**
 * `a` é anterior a `b`? Os dois como o PostgREST devolve: em microssegundos e sem
 * os zeros do fim. `Date.parse` corta em milissegundos, então dentro do mesmo
 * milissegundo quem decide são as casas que ele cortou.
 */
function antesDe(a: string, b: string): boolean {
  const ms = Date.parse(a) - Date.parse(b);
  if (ms !== 0) return ms < 0;
  const micros = (t: string) => (/\.(\d+)/.exec(t)?.[1] ?? "").padEnd(6, "0").slice(3, 6);
  return micros(a) < micros(b);
}

/** Número do jsonb vira `null` se não for número de verdade — nunca NaN. */
function numeroOuNull(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : null;
}

/**
 * CONTRA-MÉTRICA NO MESMO CORPO (doutrina `03-medida-do-proposito.md` §3.3):
 * a taxa de conversão só responde sozinha se vier junto com o custo de
 * empurrá-la — turnos até o desfecho e opt-outs. Os dois números já saem de
 * `fn_atrito_metrics` na MESMA janela, então o relatório os repete em vez de
 * recalcular. Se a RPC falhar, a contra-métrica vem `null` com a razão
 * escrita — nunca some e nunca vira 0.
 */
function lerContraMetrica(dado: unknown, motivo: string | null): unknown {
  const cliente = (
    dado && typeof dado === "object" ? (dado as { cliente?: unknown }).cliente : null
  ) as Record<string, unknown> | null;
  if (!motivo && (!cliente || typeof cliente !== "object")) {
    return {
      turnos: null,
      opt_outs: null,
      fonte: "fn_atrito_metrics",
      nota: "Contra-métrica não medida: fn_atrito_metrics não devolveu o bloco 'cliente' nesta janela.",
    };
  }
  if (motivo) {
    return { turnos: null, opt_outs: null, fonte: "fn_atrito_metrics", nota: motivo };
  }
  return {
    turnos: {
      p50: numeroOuNull(cliente?.turnos_p50),
      p90: numeroOuNull(cliente?.turnos_p90),
      denominador: "demandas encerradas na janela",
    },
    opt_outs: {
      quantidade: numeroOuNull(cliente?.descadastros),
      denominador: "contatos bloqueados na janela",
    },
    fonte:
      "fn_atrito_metrics (mesma janela; a rota /api/v1/metrics/atrito mede o restante do índice)",
    nota: "Doutrina §3.3: a taxa de conversão é publicada junto do custo de empurrá-la — turnos até o desfecho e opt-outs.",
  };
}

export async function carregarFunilDaOrganizacao(
  supabase: SupabaseClient,
  pedido: {
    organizationId: string;
    /** Início da janela, ISO, incluído. */
    de: string;
    /** Fim da janela, ISO, excluído. */
    ate: string;
    pipelineId?: string;
    /**
     * `supabase` É o cliente de serviço (o servidor MCP): a moeda da
     * organização é lida por ele. Sem isto a leitura da moeda abre o cliente
     * de serviço dela, que é o que a rota sempre fez nos dois ramos.
     */
    clienteDeServico?: true;
  },
): Promise<ResultadoDoFunil> {
  const { organizationId: orgId, de, ate, pipelineId } = pedido;

  let funil: { id: string; rotulo: string } | null = null;
  if (pipelineId) {
    const { data, error } = await supabase
      .from("crm_pipelines")
      .select("id, name")
      .eq("organization_id", orgId)
      .eq("id", pipelineId)
      .maybeSingle();
    if (error) return { ok: false, motivo: "leitura", erro: `crm_pipelines: ${error.message}` };
    if (!data) return { ok: false, motivo: "funil_nao_encontrado" };
    const linha = data as { id: string; name: string };
    funil = { id: linha.id, rotulo: linha.name };
  }

  // As duas leituras de leads (criados e encerrados) só diferem na coluna da
  // janela; cada uma ordena pela própria coluna e depois por `id`.
  const leadsPor = (coluna: "created_at" | "closed_at") =>
    lerPaginado<LeadCru>((inicio, fim, contar) => {
      let consulta = supabase
        .from("crm_leads")
        .select(COLUNAS_DO_LEAD, contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId);
      if (pipelineId) consulta = consulta.eq("pipeline_id", pipelineId);
      return consulta
        .gte(coluna, de)
        .lt(coluna, ate)
        .order(coluna, { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim);
    });

  let consultaDeEtapas = supabase
    .from("crm_stages")
    .select("id, name, pipeline_id, position")
    .eq("organization_id", orgId);
  if (pipelineId) consultaDeEtapas = consultaDeEtapas.eq("pipeline_id", pipelineId);

  let consultaDeFunis = supabase
    .from("crm_pipelines")
    .select("id, name, position")
    .eq("organization_id", orgId);
  if (pipelineId) consultaDeFunis = consultaDeFunis.eq("id", pipelineId);

  // Seis leituras na mesma janela. A de leads vem em DOIS filtros (criados e
  // encerrados) e o resultado é unido por id: é a base declarada do relatório,
  // "criados OU encerrados na janela", sem depender de `.or()` com dois
  // predicados compostos. As TRÊS de linha são paginadas (`lerPaginado`), cada
  // uma ordenada pela coluna da própria janela e depois por `id`: sem isso o
  // PostgREST corta em `max_rows` (1000) e devolve um pedaço arbitrário.
  const [
    leituraDeAtividades,
    leituraDeCriados,
    leituraDeEncerrados,
    etapasRes,
    funisRes,
    atritoRes,
  ] = await Promise.all([
    lerPaginado<AtividadeCrua>((inicio, fim, contar) =>
      supabase
        .from("crm_lead_activities")
        .select("lead_id, payload, performed_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId)
        .in("type", TIPOS_DE_PASSAGEM)
        .is(CHAVE_DO_ATENDIMENTO, null)
        .gte("performed_at", de)
        .lt("performed_at", ate)
        .order("performed_at", { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim),
    ),
    leadsPor("created_at"),
    leadsPor("closed_at"),
    consultaDeEtapas,
    consultaDeFunis,
    supabase.rpc("fn_atrito_metrics", { p_org: orgId, p_from: de, p_to: ate }),
  ]);

  for (const [nome, erro] of [
    ["crm_lead_activities", leituraDeAtividades.erro],
    ["crm_leads: criados", leituraDeCriados.erro],
    ["crm_leads: encerrados", leituraDeEncerrados.erro],
  ]) {
    if (erro) return { ok: false, motivo: "leitura", erro: `${nome}: ${erro}` };
  }
  for (const [nome, res] of [
    ["crm_stages", etapasRes],
    ["crm_pipelines", funisRes],
  ] as const) {
    if (res.error) return { ok: false, motivo: "leitura", erro: `${nome}: ${res.error.message}` };
  }

  const etapas: EtapaReferencia[] = (
    (etapasRes.data ?? []) as Array<{
      id: string;
      name: string;
      pipeline_id: string;
      position: number | string;
    }>
  ).map((e) => ({
    id: e.id,
    nome: e.name,
    pipeline_id: e.pipeline_id,
    posicao: Number(e.position),
  }));
  const etapasDoFunil = pipelineId ? new Set(etapas.map((e) => e.id)) : null;

  // `stage_changed` tem DUAS grafias no repositório: as rotas de movimento
  // gravam `from_stage_id/to_stage_id`; o agente, o handoff e a agenda gravam
  // `{ de, para }` (lib/leads/agent-stage-sync.ts, handoff-stage-move.ts,
  // appointment-stage-move.ts). Ler só a primeira descartava em silêncio
  // justamente os movimentos feitos pela IA. A reabertura automática
  // (`lead_reopened`) só diz para onde o negócio voltou, em `etapa_de_volta`.
  const atividades: AtividadeDeEtapa[] = leituraDeAtividades.linhas
    .map((a) => {
      const p = (a.payload && typeof a.payload === "object" ? a.payload : {}) as {
        from_stage_id?: string | null;
        to_stage_id?: string | null;
        de?: string | null;
        para?: string | null;
        etapa_de_volta?: string | null;
      };
      return {
        lead_id: a.lead_id,
        de: p.from_stage_id ?? p.de ?? null,
        para: p.to_stage_id ?? p.para ?? p.etapa_de_volta ?? "",
        quando: a.performed_at,
        idaParaOutroFunil: ehIdaParaOutroFunil(a.payload),
      };
    })
    .filter((a) => Boolean(a.lead_id) && Boolean(a.para))
    // Com um funil pedido, só a passagem que toca uma etapa dele.
    .filter(
      (a) =>
        etapasDoFunil === null ||
        etapasDoFunil.has(a.para) ||
        (a.de !== null && etapasDoFunil.has(a.de)),
    );

  const linhasDeLead = [...leituraDeCriados.linhas, ...leituraDeEncerrados.linhas];
  const porId = new Map<string, LeadCru>();
  for (const l of linhasDeLead) if (l.id) porId.set(l.id, l);
  // ─── O card de saída de uma troca de funil ────────────────────────────────
  //
  // O card de saída de uma troca de funil sai de `origem` e de criados: a troca o
  // encerra como perdido e cria a cópia no destino, e contar os dois cards é
  // contar um negócio duas vezes. Quem conta é a cópia, quando cai no período.
  // Quem diz qual é o card de saída é `saiuPorTrocaDeFunil`.
  // A decisão vale para a UNIÃO de criados e encerrados (o negócio criado antes
  // da janela e levado dentro dela também sai) e alimenta `origem` e a taxa.
  //
  // O vínculo `movido_para` também fica na origem de uma nova tentativa em outro
  // funil, e só a cópia separa os dois casos. Por isso as cópias são lidas, em
  // lote e na organização, para o perdido com vínculo e sem o motivo próprio
  // (com o motivo próprio ele já sai).
  const soComVinculo = [...porId.values()].filter(
    (l) =>
      l.status === "lost" &&
      l.lost_reason?.trim() !== MOTIVO_DA_TRANSFERENCIA &&
      l.levado_para?.trim(),
  );
  const idsDasCopias = [...new Set(soComVinculo.map((l) => l.levado_para!.trim()))];
  const leituraDasCopias = await buscaEmLotes<{
    id: string;
    retomado_de_lead_id: string | null;
    copia_de: string | null;
  }>(idsDasCopias, (lote) =>
    supabase
      .from("crm_leads")
      .select("id, retomado_de_lead_id, copia_de:source_metadata->clonado_de->>lead_id")
      .eq("organization_id", orgId)
      .in("id", lote),
  );
  if (leituraDasCopias.error) {
    return {
      ok: false,
      motivo: "leitura",
      erro: `crm_leads: cópias da troca: ${leituraDasCopias.error.message}`,
    };
  }
  const copias = new Map(leituraDasCopias.data.map((c) => [c.id, c]));
  const levadosPeloVinculo = soComVinculo.filter((l) => {
    const copia = copias.get(l.levado_para!.trim());
    // Vínculo para uma cópia que a leitura não vê (apagada, ou fora do que quem está na sessão enxerga): a
    // origem fica, senão o negócio não contaria em lugar nenhum. A origem com o motivo próprio sai de qualquer jeito (`saiuPorTrocaDeFunil`).
    if (!copia || copia.retomado_de_lead_id === l.id) return false;
    // Vínculo HERDADO: a cópia nasce com o `movido_para` da origem, que aponta para a cópia de outro card.
    const copiaDe = copia.copia_de?.trim();
    return !copiaDe || copiaDe === l.id;
  });

  // O vínculo sobrevive à reabertura: o card levado, reaberto e perdido de verdade
  // ainda aponta para a cópia. Quem data a troca é a atividade de ida, gravada logo
  // DEPOIS do fecho que ela descreve: se todas as idas do card são anteriores ao
  // `closed_at` atual, este fecho é outro, e é perda. Sem ida gravada (o pedido caiu
  // antes, ou o payload foi anonimizado) nada data a troca, e vale o vínculo.
  const leituraDasIdas = await lerPaginadoEmLotes<AtividadeCrua>(
    levadosPeloVinculo.map((l) => l.id),
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_lead_activities")
        .select("lead_id, payload, performed_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId)
        .eq("type", "demand_closed")
        .is(CHAVE_DO_ATENDIMENTO, null)
        .in("lead_id", lote)
        .order("performed_at", { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim),
  );
  if (leituraDasIdas.erro) {
    return {
      ok: false,
      motivo: "leitura",
      erro: `crm_lead_activities: idas da troca: ${leituraDasIdas.erro}`,
    };
  }
  const ultimaIda = new Map<string, string>();
  for (const a of leituraDasIdas.linhas) {
    if (!ehIdaParaOutroFunil(a.payload)) continue;
    const anterior = ultimaIda.get(a.lead_id);
    if (!anterior || antesDe(anterior, a.performed_at)) ultimaIda.set(a.lead_id, a.performed_at);
  }
  const fechoETroca = new Set(
    levadosPeloVinculo
      .filter((l) => {
        const ida = ultimaIda.get(l.id);
        return !ida || !l.closed_at || !antesDe(ida, l.closed_at);
      })
      .map((l) => l.id),
  );
  const saiuDaTroca = new Set(
    [...porId.values()]
      .filter((l) => saiuPorTrocaDeFunil({ ...l, destino_e_troca: fechoETroca.has(l.id) }))
      .map((l) => l.id),
  );

  const leads: LeadDaJanela[] = [...porId.values()].map((l) => ({
    id: l.id,
    pipeline_id: l.pipeline_id,
    stage_id: l.stage_id,
    status: l.status === "won" || l.status === "lost" ? l.status : "open",
    source: l.source ?? "",
    value_cents: l.value_cents,
    currency: l.currency,
    created_at: l.created_at,
    closed_at: l.closed_at,
    nao_comercial_em: l.nao_comercial_em ?? null,
    saiu_por_troca: saiuDaTroca.has(l.id),
  }));

  const funis: FunilReferencia[] = (
    (funisRes.data ?? []) as Array<{
      id: string;
      name: string;
      position: number | string;
    }>
  ).map((f) => ({ id: f.id, nome: f.name, posicao: Number(f.position) }));

  const relatorio = montarRelatorioDeFunil({
    janela: { from: de, to: ate },
    atividades,
    leads,
    etapas,
    funis,
  });

  // ─── Criados na janela e ganhos AGORA (a taxa do funil inteiro) ───────────
  //
  // Conta sobre a leitura de CRIADOS, e não sobre a união com os encerrados:
  // com a leitura de criados cortada, a união traria a mais justamente quem já
  // fechou. O corte de não comercial e o `won` são os mesmos do relatório; o
  // card de saída de uma troca (acima) fica de fora.
  const criados = new Map(
    apenasComerciais(leituraDeCriados.linhas)
      .filter((l) => !saiuDaTroca.has(l.id))
      .map((l) => [l.id, l]),
  );
  const criadosDoFunil = new Map<string, { criados: number; ganhos: number }>();
  for (const l of criados.values()) {
    const soma = criadosDoFunil.get(l.pipeline_id) ?? { criados: 0, ganhos: 0 };
    soma.criados += 1;
    if (l.status === "won") soma.ganhos += 1;
    criadosDoFunil.set(l.pipeline_id, soma);
  }
  const nomeDoFunil = new Map(funis.map((f) => [f.id, f.nome]));
  const porFunil = [...criadosDoFunil]
    .map(([pipeline_id, soma]) => ({
      pipeline_id,
      funil: nomeDoFunil.get(pipeline_id) ?? pipeline_id,
      ...soma,
    }))
    .sort((a, b) => a.funil.localeCompare(b.funil, "pt-BR"));

  const contraMetrica = lerContraMetrica(
    atritoRes.error ? null : atritoRes.data,
    atritoRes.error ? `Contra-métrica não medida nesta resposta: ${atritoRes.error.message}` : null,
  );

  const truncado =
    leituraDeAtividades.truncado ||
    leituraDeCriados.truncado ||
    leituraDeEncerrados.truncado ||
    leituraDasIdas.truncado;

  // ─── As DUAS parcelas do período (fatia 2, item 1, da #3602) ──────────────
  //
  // O funil somava `value_cents` (na matriz por origem) e não conhecia
  // `recurring_value_cents`: para quem vende setup + mensalidade, o painel
  // mostrava só o setup e a recorrência nova do mês não aparecia em número
  // nenhum. O bloco abaixo lê os ganhos da janela — os MESMOS que a leitura de
  // encerrados já trouxe, sem consulta nova — e devolve "vendido único" e
  // "recorrência nova (mensal)" lado a lado. Nunca somados: cada um no seu
  // campo, e `unico.centavos`/`recorrente_mensal.centavos` ficam `null` quando
  // a janela mistura moedas (aí vale `por_moeda`).
  const valoresDoPeriodo = separarValoresDoPeriodo({
    negocios: leituraDeEncerrados.linhas,
    janela: { from: de, to: ate },
    moedaDaOrganizacao: await moedaDaOrganizacao(
      orgId,
      pedido.clienteDeServico ? supabase : undefined,
    ),
    truncado: leituraDeEncerrados.truncado,
  });

  return {
    ok: true,
    relatorio: {
      ...relatorio,
      contra_metrica: contraMetrica,
      truncado,
      valores_do_periodo: valoresDoPeriodo,
    },
    funil,
    erroDaContraMetrica: atritoRes.error?.message ?? null,
    criadosNaJanela: {
      criados: criados.size,
      ganhos: porFunil.reduce((soma, f) => soma + f.ganhos, 0),
      porFunil,
      truncado: leituraDeCriados.truncado,
    },
  };
}
