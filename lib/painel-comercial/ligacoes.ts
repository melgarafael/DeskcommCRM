/**
 * AS LIGAÇÕES DO DISCADOR NO PAINEL COMERCIAL (métricas 1 a 6 da proposta).
 *
 * ═══ De onde vem ═══
 *
 * Do arquivo de webhooks (`webhook_events_log`, `event_type =
 * '3c.call-history-was-created'`): uma linha por tentativa, com o JSON do 3C.
 * É a fonte da v1a, e ela TEM PRAZO: o cron `webhook-log-retention` esvazia o
 * corpo depois de `WEBHOOK_LOG_BODY_RETENTION_DAYS` — a tela avisa. Esta é a
 * ÚNICA função que lê a fonte (`lerTentativas`); quando as ligações ganharem
 * tabela própria, troca-se só ela.
 *
 * ═══ O que sai daqui ═══
 *
 * Só AGREGADOS. A consulta tira do JSON apenas data, tempos, agente, campanha,
 * tabulação, motivo de desligamento e o identificador da lista (para contar
 * contatos únicos) — nunca nome, telefone nem `mailing_data` inteiro — e o
 * identificador não sai desta função: vira um número.
 *
 * ═══ Isolamento ═══
 *
 * O pool é do servidor (não passa pela RLS), então a organização é o primeiro
 * filtro do SQL e vem SEMPRE da sessão, nunca do pedido. O webhook do 3C é de
 * conta compartilhada e grava eventos de outros clientes na mesma organização;
 * o filtro pela lista de campanhas configurada é o que os deixa de fora.
 */
import type { Db } from "@/lib/db";

import { diaNoFuso } from "./funil";

export const EVENTO_DE_LIGACAO = "3c.call-history-was-created";

/**
 * O fuso de uma `call_date` SEM offset. Nas 3.008 ligações reais da Macro
 * (10 a 12/12) ela sempre veio em UTC com `Z`, um minuto antes da chegada do
 * evento; se um dia vier sem offset, é hora local do discador (Brasil), não UTC.
 */
export const FUSO_DO_DISCADOR = "America/Sao_Paulo";

/** A tabulação que conta como conexão (métrica 4). */
export const TABULACAO_DE_CONEXAO = "conectou";

/** Uma tentativa, só com o que o painel precisa (sem PII). */
export interface TentativaDeLigacao {
  /** ISO-8601: a data da chamada no 3C, ou a chegada do evento quando ela falta. */
  em: string;
  campanha_id: string | null;
  campanha: string | null;
  agente: string | null;
  fala_s: number;
  tabulacao: string | null;
  desligamento: string | null;
  identificador: string | null;
}

export interface LinhaPorAgente {
  agente: string;
  tentativas: number;
  conversas: number;
  minutos: number;
  conexoes: number;
  taxa: number | null;
}

export interface ResumoDasLigacoes {
  tentativas: number;
  /** Tentativas com agente e tempo falado > 0. Fala sem agente é caixa postal/URA e não conta. */
  conversas: number;
  minutos: number;
  conexoes: number;
  /** conexões ÷ conversas; `null` sem conversa. */
  taxa_de_conexao: number | null;
  contatos_unicos: number;
  tabulacoes: { nome: string; total: number }[];
  desligamentos: { nome: string; total: number }[];
  por_dia: { dia: string; tentativas: number; conversas: number; conexoes: number }[];
  por_campanha: { campanha_id: string | null; campanha: string; tentativas: number; conversas: number; minutos: number }[];
  por_agente: LinhaPorAgente[];
}

export interface JanelaDeLigacoes {
  /** Inclusivo. */
  inicio: Date;
  /** Exclusivo. */
  fim: Date;
}

const normal = (s: string | null): string | null => {
  const t = (s ?? "").trim();
  return t === "" ? null : t;
};

const ehConexao = (tabulacao: string | null): boolean =>
  (tabulacao ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase() === TABULACAO_DE_CONEXAO;

export const ehConversaDaSdr = (t: TentativaDeLigacao): boolean => t.agente !== null && t.fala_s > 0;

function contagem(valores: (string | null)[]): { nome: string; total: number }[] {
  const mapa = new Map<string, number>();
  for (const v of valores) {
    const n = normal(v);
    if (n) mapa.set(n, (mapa.get(n) ?? 0) + 1);
  }
  return [...mapa.entries()]
    .map(([nome, total]) => ({ nome, total }))
    .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome));
}

const minutos = (segundos: number) => Math.round((segundos / 60) * 10) / 10;

/** As tentativas → os números da tela. Pura. */
export function agregarLigacoes(tentativas: readonly TentativaDeLigacao[], fuso: string): ResumoDasLigacoes {
  const conversas = tentativas.filter(ehConversaDaSdr);
  const conexoes = conversas.filter((t) => ehConexao(t.tabulacao));

  const dias = new Map<string, { tentativas: number; conversas: number; conexoes: number }>();
  const campanhas = new Map<string, { campanha_id: string | null; campanha: string; tentativas: number; conversas: number; seg: number }>();
  const agentes = new Map<string, { tentativas: number; conversas: number; seg: number; conexoes: number }>();
  const identificadores = new Set<string>();

  for (const t of tentativas) {
    const dia = diaNoFuso(t.em, fuso);
    const d = dias.get(dia) ?? { tentativas: 0, conversas: 0, conexoes: 0 };
    const conversa = ehConversaDaSdr(t);
    const conexao = conversa && ehConexao(t.tabulacao);
    d.tentativas += 1;
    if (conversa) d.conversas += 1;
    if (conexao) d.conexoes += 1;
    dias.set(dia, d);

    const chave = t.campanha_id ?? `nome:${t.campanha ?? ""}`;
    const c = campanhas.get(chave) ?? {
      campanha_id: t.campanha_id,
      campanha: normal(t.campanha) ?? t.campanha_id ?? "—",
      tentativas: 0,
      conversas: 0,
      seg: 0,
    };
    c.tentativas += 1;
    if (conversa) {
      c.conversas += 1;
      c.seg += t.fala_s;
    }
    campanhas.set(chave, c);

    if (t.agente !== null) {
      const a = agentes.get(t.agente) ?? { tentativas: 0, conversas: 0, seg: 0, conexoes: 0 };
      a.tentativas += 1;
      if (conversa) {
        a.conversas += 1;
        a.seg += t.fala_s;
      }
      if (conexao) a.conexoes += 1;
      agentes.set(t.agente, a);
    }

    const id = normal(t.identificador);
    if (id) identificadores.add(id);
  }

  const segundosDaSdr = conversas.reduce((s, t) => s + t.fala_s, 0);
  return {
    tentativas: tentativas.length,
    conversas: conversas.length,
    minutos: minutos(segundosDaSdr),
    conexoes: conexoes.length,
    taxa_de_conexao: conversas.length ? conexoes.length / conversas.length : null,
    contatos_unicos: identificadores.size,
    tabulacoes: contagem(tentativas.map((t) => t.tabulacao)),
    desligamentos: contagem(tentativas.map((t) => t.desligamento)),
    por_dia: [...dias.entries()]
      .map(([dia, v]) => ({ dia, ...v }))
      .sort((a, b) => a.dia.localeCompare(b.dia)),
    por_campanha: [...campanhas.values()]
      .map(({ seg, ...c }) => ({ ...c, minutos: minutos(seg) }))
      .sort((a, b) => b.tentativas - a.tentativas),
    por_agente: [...agentes.entries()]
      .map(([agente, a]) => ({
        agente,
        tentativas: a.tentativas,
        conversas: a.conversas,
        minutos: minutos(a.seg),
        conexoes: a.conexoes,
        taxa: a.conversas ? a.conexoes / a.conversas : null,
      }))
      .sort((a, b) => b.conversas - a.conversas || a.agente.localeCompare(b.agente)),
  };
}

/**
 * A leitura da fonte. A janela filtra pela chegada do evento (indexada) com
 * folga de um dia e, dentro dela, pela data da chamada — a chamada chega ao
 * log segundos depois de acontecer.
 */
export async function lerTentativas(
  db: Db,
  organizationId: string,
  campanhas: readonly number[],
  janela: JanelaDeLigacoes,
): Promise<TentativaDeLigacao[]> {
  if (campanhas.length === 0) return [];
  return db.query<TentativaDeLigacao>(
    `with ev as (
       select w.received_at,
              w.payload_parsed->'call-history-was-created' as e,
              w.payload_parsed->'call-history-was-created'->'callHistory' as h
         from public.webhook_events_log w
        where w.organization_id = $1
          and w.event_type = $2
          and w.received_at >= $4::timestamptz - interval '1 day'
          and w.received_at < $5::timestamptz + interval '1 day'
          and w.payload_parsed->'call-history-was-created'->'callHistory'->'campaign'->>'id' = any($3::text[])
     ), t as (
       select coalesce(
                case
                  when (h->>'call_date') ~ '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}.*(Z|[+-]\\d{2}(:?\\d{2})?)$'
                    then (h->>'call_date')::timestamptz
                  when (h->>'call_date') ~ '^\\d{4}-\\d{2}-\\d{2}'
                    then (h->>'call_date')::timestamp at time zone $6
                end,
                received_at) as em,
              h->'campaign'->>'id' as campanha_id,
              h->'campaign'->>'name' as campanha,
              nullif(trim(coalesce(h->'agent'->>'name', nullif(h->'agent'->>'id', '0'))), '') as agente,
              case when (h->>'speaking_time') ~ '^\\d+(\\.\\d+)?$' then (h->>'speaking_time')::numeric else 0 end as fala,
              nullif(trim(h->'qualification'->>'name'), '') as tabulacao,
              nullif(trim(coalesce(e->'hangupCause'->>'text', h->'hangupCause'->>'text')), '') as desligamento,
              nullif(trim(coalesce(h->'mailing_data'->'data'->>'identifier', h->'mailing_data'->>'identifier')), '') as identificador
         from ev
     )
     select to_char(em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as em,
            campanha_id, campanha, agente, round(fala)::int as fala_s,
            tabulacao, desligamento, identificador
       from t
      where em >= $4::timestamptz and em < $5::timestamptz`,
    [
      organizationId,
      EVENTO_DE_LIGACAO,
      campanhas.map(String),
      janela.inicio.toISOString(),
      janela.fim.toISOString(),
      FUSO_DO_DISCADOR,
    ],
  );
}

/** A consulta da tela: fonte + agregação. Troca de fonte = troca de `lerTentativas`. */
export async function consultarLigacoes(
  db: Db,
  organizationId: string,
  campanhas: readonly number[],
  janela: JanelaDeLigacoes,
  fuso: string,
): Promise<ResumoDasLigacoes> {
  return agregarLigacoes(await lerTentativas(db, organizationId, campanhas, janela), fuso);
}
