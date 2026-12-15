/**
 * O FUNIL POR ORIGEM (gap G7) — a conta, sem rota nem tela.
 *
 * O relatório de funil que já existe (`lib/metrics/funil.ts`) responde "quantos
 * passam de etapa para a seguinte, de que origem vêm os ganhos". O que faltava
 * era a pergunta de CAPTAÇÃO por canal: dos que entraram pelo FORMULÁRIO e dos
 * que entraram pelo WHATSAPP, quantos se qualificaram, quantos ficaram
 * desqualificados e quantos chegaram até marcar um AGENDAMENTO. Sem isso, a
 * "taxa de qualificação do anúncio" e a "bica de desqualificados" não saem de
 * lugar nenhum — era o gap G7.
 *
 * ─── As regras que este arquivo não deixa errar ───────────────────────────
 *
 * 1. CANAL É FAMÍLIA, não o vocabulário aberto de `crm_leads.source`: `source`
 *    é aberto por doutrina de clone (sem CHECK), então um dia aparece um
 *    `instagram`, um `site`, um `whatsapp_agenda`. A família é a pergunta de
 *    negócio — "veio por formulário de anúncio ou por conversa de WhatsApp?" —
 *    e não a lista crua. O resto cai em `outro`, nunca some.
 *
 * 2. A MÉDIÇÃO NÃO INVENTA ESTADO QUE O CRM NÃO REGISTROU (a mesma lei do
 *    CPQL em `gasto-de-campanha.ts`): "qualificado" é `classificacao_inicial_status`
 *    presente E não `desqualificado` — o veredito do scoring do formulário. Um
 *    lead de WhatsApp não passa por esse scoring, então a chave está ausente
 *    e ele não conta como qualificado nem como desqualificado: fica fora do
 *    denominador da taxa, e a taxa só existe quando há quem foi de fato
 *    classificado.
 *
 * 3. AGENDAMENTO É O SLUG DA ETAPA, não a tabela de compromissos: ler
 *    `calendar_appointments` exigiria casar compromisso→contato→lead, e a
 *    régua do produto é a ETAPA de agendamento (`agendado` /
 *    `agendamento-solicitado`, o slug que `appointment-stage-move.ts` mapeia).
 *    O lead está agendado quando está HOJE numa dessas etapas — quem marcou e
 *    depois fechou conta no desfecho, não no agendamento.
 *
 * 4. TAXA SEM AMOSTRA NÃO SAI: `taxa_qualificada` é `qualificados ÷
 *    (qualificados + desqualificados)`, `null` quando esse denominador é 0 —
 *    nunca `0` fingindo medição (mesma régua de `lib/metrics/funil.ts`).
 */

/** O veredito do scoring, tal como `lib/leads/classificacao-inicial.ts` o grava. */
const STATUS_DESQUALIFICADO = "desqualificado";

/** As duas famílias de captação que a pergunta de negócio faz. */
export const ORIGENS_DAS_FAMILIAS = ["formulario", "whatsapp", "outro"] as const;
export type FamiliaDeOrigem = (typeof ORIGENS_DAS_FAMILIAS)[number];

/** `FamiliaDeOrigem` ou o rótulo do balde somado (`total`). */
export type RotaDeOrigem = FamiliaDeOrigem | "total";

/** A linha que a leitura do funil carrega para cada negócio. */
export interface LeadDoFunil {
  /** `crm_leads.source` — vocabulário aberto. */
  source: string;
  /** `crm_leads.status`: `open` | `won` | `lost`. */
  status: string;
  /**
   * `custom_fields.classificacao_inicial_status` — `desqualificado`,
   * `revisao_humana` ou a classe de score; `null` quando o negócio nunca foi
   * classificado (é o caso de qualquer lead que não veio de formulário).
   */
  classificacao: string | null;
  /** `crm_stages.slug` da etapa em que o negócio está HOJE. */
  etapa_slug: string;
}

export interface BaldeDeOrigem {
  origem: RotaDeOrigem;
  /** Todos os negócios da família na janela. */
  total: number;
  /** `classificacao_inicial_status = desqualificado`. */
  desqualificados: number;
  /** Classificados e não desqualificados. */
  qualificados: number;
  /** Hoje numa etapa de agendamento (`agendado` / `agendamento-solicitado`). */
  agendados: number;
  ganhos: number;
  perdidos: number;
  abertos: number;
  /**
   * `qualificados ÷ (qualificados + desqualificados)` — a taxa de qualificação
   * que só faz sentido para quem passou pelo scoring. `null` quando ninguém da
   * família foi classificado (é o caso de qualquer canal sem formulário).
   */
  taxa_qualificada: number | null;
}

export interface RelatorioDoFunilPorOrigem {
  base: string;
  familias: BaldeDeOrigem[];
  /** O mesmo balde somando as três famílias — o KPI "o negócio inteiro". */
  total: BaldeDeOrigem;
}

interface BaldeMutavel {
  total: number;
  desqualificados: number;
  qualificados: number;
  agendados: number;
  ganhos: number;
  perdidos: number;
  abertos: number;
}

function baldeVazio(): BaldeMutavel {
  return {
    total: 0,
    desqualificados: 0,
    qualificados: 0,
    agendados: 0,
    ganhos: 0,
    perdidos: 0,
    abertos: 0,
  };
}

function taxaQualificada(bal: BaldeMutavel): number | null {
  const amostra = bal.qualificados + bal.desqualificados;
  return amostra > 0 ? bal.qualificados / amostra : null;
}

function fecharBalde(origem: RotaDeOrigem, bal: BaldeMutavel): BaldeDeOrigem {
  return {
    origem,
    total: bal.total,
    desqualificados: bal.desqualificados,
    qualificados: bal.qualificados,
    agendados: bal.agendados,
    ganhos: bal.ganhos,
    perdidos: bal.perdidos,
    abertos: bal.abertos,
    taxa_qualificada: taxaQualificada(bal),
  };
}

/**
 * A família de captação do negócio.
 *
 * `meta_ads` é o formulário do anúncio; `whatsapp` e `whatsapp_agenda` são a
 * conversa — o canal por onde a pessoa foi atendida. O resto (`site`,
 * `manual`, `instagram`, …) é `outro`: existe para que nenhum valor novo do
 * vocabulário aberto some do relatório.
 */
export function familiaDoLead(lead: LeadDoFunil): FamiliaDeOrigem {
  if (lead.source === "meta_ads") return "formulario";
  if (lead.source === "whatsapp" || lead.source === "whatsapp_agenda") return "whatsapp";
  return "outro";
}

/**
 * O veredito de qualificação, lido com a mesma régua do CPQL de
 * `gasto-de-campanha.ts` — ausente é ausência, não verdade nem mentira a
 * inventar.
 */
export function vereditoDeQualificacao(
  classificacao: string | null,
): "qualificado" | "desqualificado" | "nao_classificado" {
  if (classificacao === null) return "nao_classificado";
  return classificacao === STATUS_DESQUALIFICADO ? "desqualificado" : "qualificado";
}

/**
 * Monta o funil por origem a partir das linhas lidas na janela.
 *
 * `etapasDeAgendamento` é o conjunto de SLUGS de etapa que contam como "já
 * agendou" — quem decide é o chamador (a rota lê `crm_stages` e passa os dois
 * slugs do `appointment-stage-move.ts`). O padrão são os dois slugs que a
 * ponte de agendamento já conhece.
 */
export function montarFunilPorOrigem(
  leads: readonly LeadDoFunil[],
  etapasDeAgendamento: readonly string[] = ["agendado", "agendamento-solicitado"],
): RelatorioDoFunilPorOrigem {
  const slugs = new Set(etapasDeAgendamento);

  const porFamilia = new Map<FamiliaDeOrigem, BaldeMutavel>();
  for (const origem of ORIGENS_DAS_FAMILIAS) porFamilia.set(origem, baldeVazio());
  const geral = baldeVazio();

  for (const lead of leads) {
    const bal = porFamilia.get(familiaDoLead(lead));
    if (!bal) continue; // inalcável: as três famílias são o universo do enum
    somar(bal, lead, slugs);
    somar(geral, lead, slugs);
  }

  return {
    base:
      "Negócios da janela, contados por família de captação (formulário do anúncio × conversa de WhatsApp × resto); qualificação e agendamento saem do que o CRM registrou — família sem formulário não tem taxa de qualificação.",
    familias: ORIGENS_DAS_FAMILIAS.map((o) => fecharBalde(o, porFamilia.get(o)!)),
    total: fecharBalde("total", geral),
  };
}

function somar(bal: BaldeMutavel, lead: LeadDoFunil, slugs: Set<string>): void {
  bal.total += 1;
  switch (lead.status) {
    case "won":
      bal.ganhos += 1;
      break;
    case "lost":
      bal.perdidos += 1;
      break;
    default:
      bal.abertos += 1;
  }
  switch (vereditoDeQualificacao(lead.classificacao)) {
    case "desqualificado":
      bal.desqualificados += 1;
      break;
    case "qualificado":
      bal.qualificados += 1;
      break;
    default:
      break; // não classificado: fora da taxa, mas dentro do total
  }
  if (slugs.has(lead.etapa_slug)) bal.agendados += 1;
}
