/**
 * O gasto da campanha vira LINHA — e a linha cruza com o resultado do CRM.
 *
 * Puro de propósito, como `tabela-de-campanhas.ts`: nenhuma rede, nenhum
 * client, nenhuma data implícita. As duas funções daqui correm o caminho G6
 * inteiro sem tocar a plataforma, e cada uma tem prova própria em
 * `gasto-de-campanha.test.ts`:
 *
 *   - `montarLinhasDeGasto`: a linha crua de insights vira o payload da
 *     tabela `meta_campaign_metrics` (a migration 9719). É a única peça que
 *     sabe converter gasto da plataforma em centavos;
 *   - `medirCampanhaDaMeta`: as linhas já gravadas somam por campanha e
 *     cruzam com os negócios da organização — CPL, CPQL, CPA e ROAS, que
 *     NUNCA foram calculáveis antes (o gasto vivia só no Gerenciador, e
 *     somava-se na abertura da tela e somia com a cota).
 *
 * ─── O link com o CRM ─────────────────────────────────────────────────────
 *
 * O lead do formulário guarda `campaign_id` em
 * `crm_leads.source_metadata.meta_lead_ads.campaign_id` (o caminho de
 * entrada de `lib/leads/lead-ads/entrada.ts`). É a campanha de onde o lead
 * veio, sem chamada à plataforma — e é a chave do cruzamento. O negócio
 * sem campanha (pixel, clique-para-WhatsApp sem campanha associada) não
 * entra em nenhuma campanha: o gasto dele simplesmente não é imputado, e é
 * isso que a contagem `leads` de cada linha diz.
 *
 * ─── Moeda: a soma honesta ────────────────────────────────────────────────
 *
 * `gastoCents` é na moeda da CONTA (`moeda` ISO 4217, como no resto do
 * schema) e o valor do negócio vem em `crm_leads.currency`. ROAS = receita
 * ÷ gasto só se soma quando as duas são a MESMA moeda; diferente (ou
 * ausência) devolve `null` — converter por câmbio seria inventar um
 * número que a plataforma não disse.
 */
import type { LinhaDeInsightCrua } from "./insights";
import type { ContaDeAnuncio } from "../types";
import { numeroOuNulo, valorIndicado } from "./tabela-de-campanhas";

/**
 * O payload da linha de `meta_campaign_metrics` (migration 9719), sem a
 * chave: `organization_id` e `dia` são do cron que grava, não da linha da
 * plataforma. O upsert do cron acrescenta os dois.
 */
export interface LinhaDeGastoDaCampanha {
  contaId: string;
  campanhaId: string;
  nome: string | null;
  gastoCents: number;
  moeda: string;
  impressoes: number | null;
  cliques: number | null;
  resultados: number | null;
  custoPorResultadoCents: number | null;
  /** O `indicator` cru da plataforma (`actions:…`) — é ele que nomeia o "resultado". */
  metricaIndicador: string | null;
}

/** A linha como mora no banco — o que a leitura do endpoint recebe. */
export interface LinhaDeSnapshotDoGasto {
  contaId: string;
  campanhaId: string;
  nome: string | null;
  gastoCents: number;
  moeda: string;
  impressoes: number | null;
  cliques: number | null;
  resultados: number | null;
  custoPorResultadoCents: number | null;
  metricaIndicador: string | null;
}

/**
 * O negócio (card do funil) já com o que o cruzamento precisa — extrato da
 * rota, não do banco: a campanha do `source_metadata`, o status, a
 * classificação inicial gravada em `custom_fields` e o valor.
 *
 * `classificado` é `true` quando `classificacao_inicial_status` ≠
 * `desqualificado` — o "qualificado" do CPQL. Card sem a chave (funil
 * antigo, ou canal sem a classificação) segue `false`: a medição nunca
 * inventa qualificação que o CRM não registrou.
 */
export interface NegocioParaMedicao {
  campanhaId: string | null;
  status: string;
  classificado: boolean;
  valorCents: number | null;
  moeda: string | null;
}

/**
 * O fator da moeda: quantas casas decimais a plataforma usa para dinheiro
 * fracionável.
 *
 * A maioria (USD, BRL, EUR, …) usa duas — o gasto `"12.34"` vira 1234
 * centavos. O JPY não tem centavos: `"12"` são 12 ienes inteiros, e
 * multiplicar por 100 daria 1200 — dez vezes o gasto real. O mapa cobre o
 * que a plataforma expõe; o fallback é o comum (2), e a moeda da conta
 * nunca sai da tela sem passar por `listarContas` — é dado da plataforma,
 * não chute nosso.
 */
const FRACIONALIDADE_POR_MOEDA: Record<string, number> = {
  JPY: 0,
  KRW: 0,
  VND: 0,
  VUV: 0,
};

/** Gasto da plataforma (unidades de moeda) → centavos da moeda da conta. */
export function gastoParaCentavos(gasto: number | null, moeda: string): number {
  if (gasto === null) return 0;
  const fator = FRACIONALIDADE_POR_MOEDA[moeda] ?? 2;
  return Math.round(gasto * 10 ** fator);
}

/**
 * A linha crua de insights → a linha do banco.
 *
 * A ausência segue a doutrina da `tabela-de-campanhas.ts`: métrica que não
 * veio é `null`, não `0` — "impressões 0" afirma medição, e a linha que
 * não veiculou não tem medição. O gasto é a exceção por construção:
 * `spend_cents` é `NOT NULL default 0` na migration, porque "não gastou
 * nada no dia" é a afirmação verdadeira — e a campanha que não veiculou
 * de fato chega SEM `spend`, a ausência que a regra converte em zero.
 */
export function montarLinhasDeGasto(
  insights: readonly LinhaDeInsightCrua[],
  contaId: string,
  moeda: string,
): LinhaDeGastoDaCampanha[] {
  const linhas: LinhaDeGastoDaCampanha[] = [];

  for (const linha of insights) {
    const campanhaId = linha.campaign_id;
    if (!campanhaId) continue; // linha sem id não tem identidade para gravar

    const resultado = valorIndicado(linha.results);
    const custo = valorIndicado(linha.cost_per_result);
    const gasto = numeroOuNulo(linha.spend);

    linhas.push({
      contaId,
      campanhaId,
      // O nome do insight é o do dia; é ele que a linha do banco carrega —
      // a renomeação da campanha não reescreve o histórico.
      nome: linha.campaign_name ?? null,
      gastoCents: gastoParaCentavos(gasto, moeda),
      moeda,
      impressoes: numeroOuNulo(linha.impressions),
      // O clique que a linha de métricas usa é o do link (o Connect rate
      // já escolheu este numerador em `tabela-de-campanhas.ts`).
      cliques: numeroOuNulo(linha.inline_link_clicks),
      resultados: resultado.valor,
      // `cost_per_result` em centavos: a plataforma manda a moeda da conta;
      // a conversão é a mesma do gasto. A ausência segue a regra de cima.
      custoPorResultadoCents:
        custo.valor !== null ? gastoParaCentavos(custo.valor, moeda) : null,
      metricaIndicador: resultado.indicador ?? custo.indicador,
    });
  }

  return linhas;
}

/** A moeda da conta de onde saiu o gasto — para a conversão acima não ser palpite. */
export function moedaDaConta(contas: readonly ContaDeAnuncio[], contaId: string): string {
  const conta = contas.find((c) => c.id === contaId);
  return conta?.moeda ?? "USD";
}

// ─────────────────────────────────────────────────────────────────────────
// O cruzamento com o resultado do CRM
// ─────────────────────────────────────────────────────────────────────────

export interface MetricaDaCampanha {
  campanhaId: string;
  nome: string | null;
  contaId: string;
  moeda: string;
  gastoCents: number;
  impressoes: number | null;
  cliques: number | null;
  resultados: number | null;
  custoPorResultadoCents: number | null;
  metricaIndicador: string | null;
  /** Negócios do período que guardam esta `campaign_id` no `source_metadata`. */
  leads: number;
  /** Os qualificados entre eles (`classificacao_inicial_status` ≠ `desqualificado`). */
  leadsQualificados: number;
  /** Negócios `won` do período atribuídos à campanha. */
  ganhos: number;
  /**
   * Somatório dos `value_cents` dos ganhos — só quando todos são na moeda
   * da conta; diferente ou ausente, `null` (a soma honesta, ver o cabeçalho).
   */
  receitaCents: number | null;
  /** Custo por lead: `gastoCents ÷ leads`. Denominador zero → `null`, nunca 0. */
  cplCents: number | null;
  /** Custo por lead qualificado: `gastoCents ÷ leadsQualificados`. */
  cpqlCents: number | null;
  /** Custo por aquisição: `gastoCents ÷ ganhos`. */
  cpaCents: number | null;
  /** ROAS: `receitaCents ÷ gastoCents` — exige as duas e a mesma moeda. */
  roas: number | null;
}

export interface TotaisDaMedicao {
  gastoCents: number;
  leads: number;
  leadsQualificados: number;
  ganhos: number;
  /** `null` quando as campanhas do conjunto falam mais de uma moeda de receita. */
  receitaCents: number | null;
  cplCents: number | null;
  cpqlCents: number | null;
  cpaCents: number | null;
  roas: number | null;
}

export interface MedicaoDaCampanhaDaMeta {
  campanhas: MetricaDaCampanha[];
  totais: TotaisDaMedicao;
}

/** Divisão de custo por resultado: denominador zero devolve `null`, nunca `Infinity`. */
function custoMedio(numeradorCents: number, denominador: number): number | null {
  if (denominador === 0) return null;
  return Math.round(numeradorCents / denominador);
}

/** Soma duas métricas onde `null` é ausência: só some quando ambas vieram. */
function somaAusente(acumulado: number | null, parte: number | null): number | null {
  if (parte === null) return acumulado;
  return acumulado === null ? parte : acumulado + parte;
}

interface Acumulada {
  linha: MetricaDaCampanha;
  receitaTotal: number;
  /** As moedas de receita vistas nos `won` desta campanha — uma ≠ soma honesta. */
  moedasDaReceita: Set<string>;
}

/**
 * Soma as linhas por `(conta, campanha)` e cruza com os negócios.
 *
 * A soma por campanha existe porque o dia é uma linha e o PERÍODO do
 * endpoint pode ter vários dias: o gasto do período é a soma das linhas
 * do intervalo, e a contagem de negócios já é do período (a rota filtra).
 * As métricas de volume somam; as ausentes seguem ausentes (`somaAusente`).
 *
 * O cruzamento é por `campaign_id` — a chave que o lead do formulário
 * guarda no `source_metadata`. Negócio sem `campaign_id` não entra em
 * nenhuma campanha, e campanha sem negócio não inventa contagem: os dois
 * lados ficam com o que têm.
 */
export function medirCampanhaDaMeta(
  snapshots: readonly LinhaDeSnapshotDoGasto[],
  negocios: readonly NegocioParaMedicao[],
): MedicaoDaCampanhaDaMeta {
  const porChave = new Map<string, Acumulada>();

  for (const snap of snapshots) {
    const chave = `${snap.contaId}:${snap.campanhaId}`;
    let acumulada = porChave.get(chave);
    if (!acumulada) {
      acumulada = {
        linha: {
          campanhaId: snap.campanhaId,
          nome: snap.nome,
          contaId: snap.contaId,
          moeda: snap.moeda,
          gastoCents: 0,
          impressoes: null,
          cliques: null,
          resultados: null,
          custoPorResultadoCents: null,
          metricaIndicador: null,
          leads: 0,
          leadsQualificados: 0,
          ganhos: 0,
          receitaCents: null,
          cplCents: null,
          cpqlCents: null,
          cpaCents: null,
          roas: null,
        },
        receitaTotal: 0,
        moedasDaReceita: new Set<string>(),
      };
      porChave.set(chave, acumulada);
    }

    const l = acumulada.linha;
    l.gastoCents += snap.gastoCents;
    l.impressoes = somaAusente(l.impressoes, snap.impressoes);
    l.cliques = somaAusente(l.cliques, snap.cliques);
    l.resultados = somaAusente(l.resultados, snap.resultados);
    // Métricas derivadas não somam dia a dia: a primeira que veio vence,
    // e a soma honesta do período é a divisão final (gasto ÷ resultado),
    // que o `custoMedio` abaixo refaz.
    l.custoPorResultadoCents = l.custoPorResultadoCents ?? snap.custoPorResultadoCents;
    l.metricaIndicador = l.metricaIndicador ?? snap.metricaIndicador;
  }

  const porCampanha = new Map<string, Acumulada>(); // campaign_id → acumulada (o lado do CRM)
  for (const acumulada of porChave.values()) {
    porCampanha.set(acumulada.linha.campanhaId, acumulada);
  }

  for (const neg of negocios) {
    if (neg.campanhaId === null) continue;
    const acumulada = porCampanha.get(neg.campanhaId);
    if (!acumulada) continue;
    acumulada.linha.leads += 1;
    if (neg.classificado) acumulada.linha.leadsQualificados += 1;
    if (neg.status === "won") {
      acumulada.linha.ganhos += 1;
      // O ganho SEMPRE conta no CPA; só a soma da receita precisa de valor e
      // moeda — sem eles não há número para somar, e inventar câmbio seria o
      // defeito que a `null` existe para não criar.
      if (neg.valorCents !== null && neg.moeda !== null) {
        acumulada.receitaTotal += neg.valorCents;
        acumulada.moedasDaReceita.add(neg.moeda);
      }
    }
  }
  const campanhas: MetricaDaCampanha[] = [];
  const totais: TotaisDaMedicao = {
    gastoCents: 0,
    leads: 0,
    leadsQualificados: 0,
    ganhos: 0,
    receitaCents: null,
    cplCents: null,
    cpqlCents: null,
    cpaCents: null,
    roas: null,
  };
  let receitaDoConjunto = 0;
  let moedaDaReceita: string | null = null;

  for (const { linha, receitaTotal, moedasDaReceita } of porChave.values()) {
    linha.cplCents = custoMedio(linha.gastoCents, linha.leads);
    linha.cpqlCents = custoMedio(linha.gastoCents, linha.leadsQualificados);
    linha.cpaCents = custoMedio(linha.gastoCents, linha.ganhos);

    // Receita entra SÓ quando todos os `won` falam a moeda da conta —
    // soma mista seria câmbio inventado.
    if (receitaTotal > 0 && moedasDaReceita.size === 1 && [...moedasDaReceita][0] === linha.moeda) {
      linha.receitaCents = receitaTotal;
    }
    linha.roas =
      linha.gastoCents > 0 && linha.receitaCents !== null
        ? linha.receitaCents / linha.gastoCents
        : null;

    campanhas.push(linha);

    totais.gastoCents += linha.gastoCents;
    totais.leads += linha.leads;
    totais.leadsQualificados += linha.leadsQualificados;
    totais.ganhos += linha.ganhos;
    if (linha.receitaCents !== null) {
      if (moedaDaReceita === null) moedaDaReceita = linha.moeda;
      if (moedaDaReceita === linha.moeda) receitaDoConjunto += linha.receitaCents;
    }
  }

  if (moedaDaReceita !== null) totais.receitaCents = receitaDoConjunto;
  totais.cplCents = custoMedio(totais.gastoCents, totais.leads);
  totais.cpqlCents = custoMedio(totais.gastoCents, totais.leadsQualificados);
  totais.cpaCents = custoMedio(totais.gastoCents, totais.ganhos);
  totais.roas =
    totais.gastoCents > 0 && totais.receitaCents !== null
      ? totais.receitaCents / totais.gastoCents
      : null;

  return { campanhas, totais };
}
