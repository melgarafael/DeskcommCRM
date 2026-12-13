/**
 * O FUNIL, A ORIGEM E O RANKING DO PAINEL COMERCIAL — as contas, puras.
 *
 * A leitura do banco (`leitura.ts`) entrega linhas mínimas — sem nome, sem
 * telefone, sem título do negócio — e tudo o que a tela mostra sai daqui, como
 * agregado. Puro de propósito: a régua de cada número é testável com fixture.
 *
 * Réguas que valem para todas as abas:
 *  - EMPREENDIMENTO = o funil do lead; a etiqueta `safira-base-antiga` conta
 *    como Safira (`empreendimento.ts`, a mesma da roleta).
 *  - ORIGEM: teste fica FORA de tudo; repescagem = importação de base; o resto
 *    é tráfego/mídia (`categoriaDaOrigem`).
 *  - O lead que SAIU por troca de funil (`MOTIVO_DA_TRANSFERENCIA`) fica fora
 *    de TODAS as contas: ele continua vivo no funil de destino, como outro lead.
 *  - ENTRADA numa etapa = `stage_changed` para ela, ou o NASCIMENTO do lead
 *    nela (a etapa inicial).
 *  - VISITA = entrada numa etapa cujo nome está na configuração
 *    (`etapas.visita_agendada` / `visita_realizada`).
 *  - CORRETOR da visita = o do log da roleta vigente na data da visita.
 */
import { MOTIVO_DA_TRANSFERENCIA } from "@/lib/leads/motivo-da-perda";

import type { ConfigDoPainel } from "./config";
import { empreendimentoDoLead } from "./empreendimento";

export const GRUPO_SAFIRA = "safira";

export type CategoriaDaOrigem = "trafego" | "repescagem" | "teste";
export type FiltroDeFonte = "todas" | "trafego" | "repescagem";

/** O lead como a leitura entrega: só o que as contas usam. */
export interface LeadDoPainel {
  id: string;
  pipeline_id: string;
  stage_id: string;
  status: string;
  tags: string[];
  source: string | null;
  lost_reason: string | null;
  lost_from_stage_id: string | null;
  created_at: string;
  closed_at: string | null;
  stage_changed_at: string | null;
  /** `custom_fields` lidos (só estas chaves). */
  campos: Partial<Record<CampoDeOrigem | "corretor_nome", string | null>>;
}

export interface EntradaDeEtapa {
  lead_id: string;
  stage_id: string;
  em: string;
  por: string | null;
}

/** Uma atribuição do log da roleta: a partir de `em`, o lead é deste corretor. */
export interface AtribuicaoDoLog {
  lead_id: string;
  em: string;
  corretor: string | null;
}

export interface EtapaDoPainel {
  id: string;
  pipeline_id: string;
  nome: string;
  posicao: number;
  is_won: boolean;
  is_lost: boolean;
}

export interface FunilDoPainel {
  id: string;
  nome: string;
  posicao: number;
}

export interface JanelaDoPainel {
  inicio: Date;
  fim: Date;
}

export interface Filtros {
  empreendimento: string;
  fonte: FiltroDeFonte;
}

/** As chaves de `custom_fields` que a aba Origem lê. Hoje (12/12) só as duas primeiras têm dado. */
export const CAMPOS_DE_ORIGEM = [
  "cluster_origem",
  "interesse_inicial",
  "utm_source",
  "utm_campaign",
  "conjunto",
  "utm_content",
  "utm_term",
  "publico",
] as const;
export type CampoDeOrigem = (typeof CAMPOS_DE_ORIGEM)[number];

// ─── Réguas ─────────────────────────────────────────────────────────────────

const normal = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

const casa = (valor: string, lista: readonly string[]) =>
  lista.some((item) => {
    const n = normal(item);
    return n !== "" && (valor === n || valor.startsWith(n));
  });

export function categoriaDaOrigem(
  lead: Pick<LeadDoPainel, "source" | "tags">,
  origem: ConfigDoPainel["origem"],
): CategoriaDaOrigem {
  const fonte = normal(lead.source);
  if (fonte && casa(fonte, origem.teste)) return "teste";
  if (empreendimentoDoLead({ pipeline_id: null, tags: lead.tags })?.tipo === "safira_base_antiga") return "repescagem";
  if (fonte && casa(fonte, origem.repescagem)) return "repescagem";
  return "trafego";
}

/** A chave do empreendimento do lead no painel: o id do funil, ou `safira`. */
export function grupoDoLead(lead: Pick<LeadDoPainel, "pipeline_id" | "tags">): string {
  return empreendimentoDoLead(lead)?.tipo === "safira_base_antiga" ? GRUPO_SAFIRA : lead.pipeline_id;
}

export type PapelDaEtapa = "visita_agendada" | "visita_realizada" | null;

export function papelDaEtapa(nome: string, etapas: ConfigDoPainel["etapas"]): PapelDaEtapa {
  const n = normal(nome);
  if (etapas.visita_agendada.some((e) => normal(e) === n)) return "visita_agendada";
  if (etapas.visita_realizada.some((e) => normal(e) === n)) return "visita_realizada";
  return null;
}

const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : Number.NaN);
const dentro = (iso: string | null, j: JanelaDoPainel) => {
  const t = ms(iso);
  return t >= j.inicio.getTime() && t < j.fim.getTime();
};

export function diaNoFuso(iso: string, fuso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(iso),
  );
}

function mediana(valores: number[]): number | null {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 ? v[meio]! : (v[meio - 1]! + v[meio]!) / 2;
}

const DIA_MS = 86_400_000;

// ─── O recorte comum ────────────────────────────────────────────────────────

export interface Base {
  leads: LeadDoPainel[];
  entradas: EntradaDeEtapa[];
  etapas: EtapaDoPainel[];
  funis: FunilDoPainel[];
  atribuicoes: AtribuicaoDoLog[];
}

export interface Recorte {
  /** Os leads que passam nos filtros, sem os de teste. */
  leads: LeadDoPainel[];
  porId: Map<string, LeadDoPainel>;
  /** Entradas no período, só desses leads. */
  entradas: EntradaDeEtapa[];
  etapaPorId: Map<string, EtapaDoPainel>;
  categoria: Map<string, CategoriaDaOrigem>;
}

function saiuPorTroca(l: Pick<LeadDoPainel, "status" | "lost_reason">): boolean {
  return l.status === "lost" && l.lost_reason === MOTIVO_DA_TRANSFERENCIA;
}

export function recortar(base: Base, config: ConfigDoPainel, filtros: Filtros, janela: JanelaDoPainel): Recorte {
  const categoria = new Map<string, CategoriaDaOrigem>();
  const leads = base.leads.filter((l) => {
    if (saiuPorTroca(l)) return false;
    const c = categoriaDaOrigem(l, config.origem);
    categoria.set(l.id, c);
    if (c === "teste") return false;
    if (filtros.fonte !== "todas" && c !== filtros.fonte) return false;
    if (filtros.empreendimento !== "todos" && grupoDoLead(l) !== filtros.empreendimento) return false;
    return true;
  });
  const porId = new Map(leads.map((l) => [l.id, l]));
  return {
    leads,
    porId,
    entradas: base.entradas.filter((e) => porId.has(e.lead_id) && dentro(e.em, janela)),
    etapaPorId: new Map(base.etapas.map((e) => [e.id, e])),
    categoria,
  };
}

/** Os empreendimentos que o filtro oferece: cada funil e, se houver lead com a etiqueta, a Safira. */
export function empreendimentosDisponiveis(base: Base): { id: string; nome: string }[] {
  const lista = [...base.funis].sort((a, b) => a.posicao - b.posicao).map((f) => ({ id: f.id, nome: f.nome }));
  if (base.leads.some((l) => grupoDoLead(l) === GRUPO_SAFIRA)) {
    lista.push({ id: GRUPO_SAFIRA, nome: "Safira (base antiga)" });
  }
  return lista;
}

// ─── Funil ──────────────────────────────────────────────────────────────────

export interface EtapaNoFunil {
  id: string;
  nome: string;
  /** Leads que estão nela agora (abertos; ganho/perdido nas etapas finais). */
  atuais: number;
  /** Leads distintos que entraram nela no período. */
  entradas: number;
  /** Dos que entraram na etapa anterior no período, quantos também entraram nesta. `null` na primeira. */
  conversao: number | null;
  /** Mediana, em dias, do tempo parado dos abertos nela. */
  mediana_parado_dias: number | null;
}

export interface FunilDoEmpreendimento {
  id: string;
  nome: string;
  etapas: EtapaNoFunil[];
  abertos: number;
  parado: { mediana_dias: number | null; faixas: { faixa: string; total: number }[] };
  perdidos: { motivo: string; total: number }[];
  perdidos_por_etapa: { etapa: string; total: number }[];
}

export const FAIXAS_DE_PARADO = [
  { faixa: "0–1d", ate: 1 },
  { faixa: "1–3d", ate: 3 },
  { faixa: "3–7d", ate: 7 },
  { faixa: "7d+", ate: Number.POSITIVE_INFINITY },
] as const;

function diasParado(l: LeadDoPainel, agora: Date): number {
  const desde = ms(l.stage_changed_at ?? l.created_at);
  return Number.isNaN(desde) ? 0 : Math.max(0, (agora.getTime() - desde) / DIA_MS);
}


export function agregarFunil(
  base: Base,
  recorte: Recorte,
  janela: JanelaDoPainel,
  agora: Date,
): FunilDoEmpreendimento[] {
  const grupos = new Map<string, LeadDoPainel[]>();
  for (const l of recorte.leads) {
    const g = grupoDoLead(l);
    grupos.set(g, [...(grupos.get(g) ?? []), l]);
  }
  const nomes = new Map(empreendimentosDisponiveis(base).map((e) => [e.id, e.nome]));
  const posicaoDoFunil = new Map(base.funis.map((f) => [f.id, f.posicao]));

  return [...grupos.entries()]
    .map(([id, leads]) => {
      const funisDoGrupo = new Set(leads.map((l) => l.pipeline_id));
      const etapas = base.etapas
        .filter((e) => funisDoGrupo.has(e.pipeline_id))
        .sort(
          (a, b) =>
            (posicaoDoFunil.get(a.pipeline_id) ?? 0) - (posicaoDoFunil.get(b.pipeline_id) ?? 0) ||
            a.posicao - b.posicao,
        );
      const ids = new Set(leads.map((l) => l.id));
      const entradas = recorte.entradas.filter((e) => ids.has(e.lead_id));
      const passou = (etapa: string) => new Set(entradas.filter((e) => e.stage_id === etapa).map((e) => e.lead_id));
      const abertos = leads.filter((l) => l.status === "open");

      let anterior: Set<string> | null = null;
      const linhas: EtapaNoFunil[] = etapas.map((etapa) => {
        const aqui = passou(etapa.id);
        let conversao: number | null = null;
        // A conversão anda pelas etapas do caminho; a de perda não é degrau.
        if (!etapa.is_lost) {
          if (anterior && anterior.size) conversao = [...anterior].filter((l) => aqui.has(l)).length / anterior.size;
          anterior = aqui;
        }
        const nela = leads.filter((l) => l.stage_id === etapa.id);
        const atuais = etapa.is_won || etapa.is_lost ? nela.length : nela.filter((l) => l.status === "open").length;
        return {
          id: etapa.id,
          nome: etapa.nome,
          atuais,
          entradas: aqui.size,
          conversao,
          mediana_parado_dias: mediana(
            nela.filter((l) => l.status === "open").map((l) => diasParado(l, agora)),
          ),
        };
      });

      const dias = abertos.map((l) => diasParado(l, agora));
      const perdidosNoPeriodo = leads.filter(
        (l) => l.status === "lost" && dentro(l.closed_at, janela),
      );
      const conta = (valores: string[]) => {
        const m = new Map<string, number>();
        for (const v of valores) m.set(v, (m.get(v) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
      };
      return {
        id,
        nome: nomes.get(id) ?? id,
        etapas: linhas,
        abertos: abertos.length,
        parado: {
          mediana_dias: mediana(dias),
          faixas: FAIXAS_DE_PARADO.map((f, i) => ({
            faixa: f.faixa,
            total: dias.filter((d) => d < f.ate && d >= (i === 0 ? 0 : FAIXAS_DE_PARADO[i - 1]!.ate)).length,
          })),
        },
        perdidos: conta(perdidosNoPeriodo.map((l) => l.lost_reason?.trim() || "sem motivo")).map(([motivo, total]) => ({
          motivo,
          total,
        })),
        perdidos_por_etapa: conta(
          perdidosNoPeriodo.map((l) => recorte.etapaPorId.get(l.lost_from_stage_id ?? "")?.nome ?? "—"),
        ).map(([etapa, total]) => ({ etapa, total })),
      };
    })
    .sort((a, b) => a.nome.localeCompare(b.nome));
}

// ─── Visitas ────────────────────────────────────────────────────────────────

export interface Visita {
  lead: LeadDoPainel;
  papel: Exclude<PapelDaEtapa, null>;
  em: string;
  por: string | null;
}

/** As entradas do período em etapas de visita, uma por lead e papel (a primeira). */
export function visitasDoPeriodo(recorte: Recorte, config: ConfigDoPainel): Visita[] {
  const vistas = new Set<string>();
  const visitas: Visita[] = [];
  for (const e of [...recorte.entradas].sort((a, b) => ms(a.em) - ms(b.em))) {
    const etapa = recorte.etapaPorId.get(e.stage_id);
    const papel = etapa ? papelDaEtapa(etapa.nome, config.etapas) : null;
    const lead = recorte.porId.get(e.lead_id);
    if (!papel || !lead) continue;
    const chave = `${papel}:${lead.id}`;
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    visitas.push({ lead, papel, em: e.em, por: e.por });
  }
  return visitas;
}

// ─── Origem ─────────────────────────────────────────────────────────────────

export interface LinhaDeOrigem {
  valor: string;
  leads_novos: number;
  visitas_agendadas: number;
  visitas_realizadas: number;
}

export interface QuebraDeOrigem {
  campo: CampoDeOrigem;
  /** `false` = nenhum lead tem o campo: a tela mostra "aguardando dado". */
  com_dado: boolean;
  linhas: LinhaDeOrigem[];
}

export interface ResumoDaOrigem {
  por_categoria: LinhaDeOrigem[];
  por_fonte: LinhaDeOrigem[];
  campos: QuebraDeOrigem[];
}

function quebra(
  recorte: Recorte,
  visitas: Visita[],
  janela: JanelaDoPainel,
  valorDe: (l: LeadDoPainel) => string | null,
): LinhaDeOrigem[] {
  const linhas = new Map<string, LinhaDeOrigem>();
  const linha = (v: string) => {
    const atual = linhas.get(v) ?? { valor: v, leads_novos: 0, visitas_agendadas: 0, visitas_realizadas: 0 };
    linhas.set(v, atual);
    return atual;
  };
  for (const l of recorte.leads) {
    const v = valorDe(l);
    if (v && dentro(l.created_at, janela)) linha(v).leads_novos += 1;
  }
  for (const visita of visitas) {
    const v = valorDe(visita.lead);
    if (!v) continue;
    if (visita.papel === "visita_agendada") linha(v).visitas_agendadas += 1;
    else linha(v).visitas_realizadas += 1;
  }
  return [...linhas.values()].sort(
    (a, b) => b.visitas_agendadas - a.visitas_agendadas || b.leads_novos - a.leads_novos || a.valor.localeCompare(b.valor),
  );
}

export function agregarOrigem(recorte: Recorte, visitas: Visita[], janela: JanelaDoPainel): ResumoDaOrigem {
  const valorDoCampo = (campo: CampoDeOrigem) => (l: LeadDoPainel) => {
    const v = l.campos[campo];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  return {
    por_categoria: quebra(recorte, visitas, janela, (l) => recorte.categoria.get(l.id) ?? null),
    por_fonte: quebra(recorte, visitas, janela, (l) => l.source?.trim() || "sem fonte"),
    campos: CAMPOS_DE_ORIGEM.map((campo) => ({
      campo,
      com_dado: recorte.leads.some((l) => valorDoCampo(campo)(l) !== null),
      linhas: quebra(recorte, visitas, janela, valorDoCampo(campo)),
    })),
  };
}

// ─── Visão geral e ranking ──────────────────────────────────────────────────

export interface NumerosDoTopo {
  leads_trafego: number;
  leads_repescagem: number;
  visitas_agendadas: number;
  visitas_realizadas: number;
}

export function numerosDoTopo(recorte: Recorte, visitas: Visita[], janela: JanelaDoPainel): NumerosDoTopo {
  const novos = recorte.leads.filter((l) => dentro(l.created_at, janela));
  return {
    leads_trafego: novos.filter((l) => recorte.categoria.get(l.id) === "trafego").length,
    leads_repescagem: novos.filter((l) => recorte.categoria.get(l.id) === "repescagem").length,
    visitas_agendadas: visitas.filter((v) => v.papel === "visita_agendada").length,
    visitas_realizadas: visitas.filter((v) => v.papel === "visita_realizada").length,
  };
}

export interface DiaDaSerie {
  dia: string;
  leads_novos: number;
  visitas_agendadas: number;
}

export function serieDiaria(recorte: Recorte, visitas: Visita[], janela: JanelaDoPainel, fuso: string): DiaDaSerie[] {
  const dias = new Map<string, DiaDaSerie>();
  const dia = (iso: string) => {
    const d = diaNoFuso(iso, fuso);
    const atual = dias.get(d) ?? { dia: d, leads_novos: 0, visitas_agendadas: 0 };
    dias.set(d, atual);
    return atual;
  };
  for (const l of recorte.leads) if (dentro(l.created_at, janela)) dia(l.created_at).leads_novos += 1;
  for (const v of visitas) if (v.papel === "visita_agendada") dia(v.em).visitas_agendadas += 1;
  return [...dias.values()].sort((a, b) => a.dia.localeCompare(b.dia));
}

export interface LinhaDoRanking {
  nome: string;
  visitas_agendadas: number;
  visitas_realizadas: number;
}

export const SEM_CORRETOR = "sem corretor";

/**
 * Corretores: cada visita vai para o corretor do LOG da roleta vigente na data
 * dela (a última atribuição com data menor ou igual), e não para o corretor de
 * hoje — uma troca posterior não leva as visitas antigas junto. Sem atribuição
 * anterior, "sem corretor".
 */
export function rankingDeCorretores(visitas: Visita[], atribuicoes: readonly AtribuicaoDoLog[]): LinhaDoRanking[] {
  const porLead = new Map<string, AtribuicaoDoLog[]>();
  for (const a of atribuicoes) porLead.set(a.lead_id, [...(porLead.get(a.lead_id) ?? []), a]);
  for (const lista of porLead.values()) lista.sort((x, y) => ms(x.em) - ms(y.em));
  const corretorEm = (v: Visita) => {
    let vigente: string | null = null;
    for (const a of porLead.get(v.lead.id) ?? []) {
      if (ms(a.em) > ms(v.em)) break;
      vigente = a.corretor?.trim() || null;
    }
    return vigente ?? SEM_CORRETOR;
  };
  return rankingPor(visitas, corretorEm);
}

/** Quem moveu o lead para a etapa de visita (o id do usuário; a tela põe o nome). */
export function rankingDeQuemMoveu(visitas: Visita[]): LinhaDoRanking[] {
  return rankingPor(visitas, (v) => v.por ?? "—");
}

function rankingPor(visitas: Visita[], chave: (v: Visita) => string): LinhaDoRanking[] {
  const m = new Map<string, LinhaDoRanking>();
  for (const v of visitas) {
    const k = chave(v);
    const linha = m.get(k) ?? { nome: k, visitas_agendadas: 0, visitas_realizadas: 0 };
    if (v.papel === "visita_agendada") linha.visitas_agendadas += 1;
    else linha.visitas_realizadas += 1;
    m.set(k, linha);
  }
  return [...m.values()].sort(
    (a, b) => b.visitas_realizadas - a.visitas_realizadas || b.visitas_agendadas - a.visitas_agendadas || a.nome.localeCompare(b.nome),
  );
}
