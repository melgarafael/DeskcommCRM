/**
 * A RODADA DE IDA E VOLTA: quem é publicado agora.
 *
 * Duas filas. Quem tem mudança a levar (compromisso novo, alterado no CRM, ou
 * conflito já decidido) vai primeiro e um a um. Quem está em dia é conferido em
 * LOTE, uma leitura por agenda, e só o que diferir do último acerto passa pelo
 * caminho individual.
 *
 * Roda com service role: TODA consulta filtra `organization_id`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import type { AppDaMicrosoft } from "./config";
import { ErroDoGraph, graphDaMicrosoft, type EventoDaJanela } from "./graph";
import { ladoDoOutlook, publicarNoOutlook, type ItemDaFila } from "./publicacao";
import {
  acessoValido,
  COLUNAS_DA_CONEXAO,
  marcarParaReconectar,
  PrecisaReconectar,
  type ConexaoDaMicrosoft,
} from "./sync";

/** Teto por rodada de quem tem mudança a levar. */
export const LOTE_URGENTE = 25;
/** Teto por rodada de quem é só conferido. */
export const LOTE_DA_RELEITURA = 500;
/** Teto por rodada, dentro da releitura, do que precisa ser olhado um a um. */
export const LOTE_INDIVIDUAL = 25;

const DIA_MS = 24 * 60 * 60_000;
const INTERVALO_MS = 5 * 60_000;
const RECUO_MS = 15 * 60_000;
/** O Graph recusa janela de `calendarView` maior que 1825 dias. */
const JANELA_MAXIMA_MS = 1800 * DIA_MS;
/** Ids por UPDATE: a lista viaja na URL. */
const IDS_POR_VEZ = 100;

const COLUNAS =
  "organization_id,appointment_id,user_id,connection_id,external_calendar_id,state,event_id,base_starts_at,base_ends_at,synced_at";

export interface LinhaDaFila extends ItemDaFila {
  state: string | null;
  event_id: string | null;
  base_starts_at: string | null;
  base_ends_at: string | null;
  synced_at: string | null;
}

export interface Efeito {
  processados: number;
  conflitos: number;
  falhas: number;
}

export async function publicarPendentes(
  db: SupabaseClient,
  app: AppDaMicrosoft,
  deps: { agora?: Date; buscar?: typeof fetch; publicar?: typeof publicarNoOutlook } = {},
): Promise<Map<string, Efeito>> {
  const agora = deps.agora ?? new Date();
  const publicar = deps.publicar ?? publicarNoOutlook;
  const efeitos = new Map<string, Efeito>();
  const contar = (org: string, campo: keyof Efeito) => {
    const total = efeitos.get(org) ?? { processados: 0, conflitos: 0, falhas: 0 };
    total[campo] += 1;
    efeitos.set(org, total);
  };
  const umAUm = async (itens: readonly ItemDaFila[]) => {
    for (const item of itens) {
      const desfecho = await publicar(db, app, item, { buscar: deps.buscar }).catch(
        () => "falha" as const,
      );
      if (desfecho === "processado") contar(item.organization_id, "processados");
      if (desfecho === "conflito") contar(item.organization_id, "conflitos");
      if (desfecho === "falha") contar(item.organization_id, "falhas");
    }
  };
  const vencidos = (urgente: boolean) =>
    db
      .from("calendar_outlook_push_queue")
      .select(COLUNAS)
      .eq("urgente", urgente)
      .lte("next_attempt_at", agora.toISOString());
  // Falha na fila não pode parar a leitura da ocupação.
  const semFila = (code: string) =>
    logger.error("[agenda.microsoft.publicacao] fila indisponível", { code });

  const urgentes = await vencidos(true)
    .order("com_erro")
    .order("next_attempt_at")
    .limit(LOTE_URGENTE);
  if (urgentes.error) semFila(urgentes.error.code);
  else await umAUm((urgentes.data ?? []) as unknown as LinhaDaFila[]);

  const emDia = await vencidos(false).order("next_attempt_at").limit(LOTE_DA_RELEITURA);
  if (emDia.error) {
    semFila(emDia.error.code);
    return efeitos;
  }
  const linhas = (emDia.data ?? []) as unknown as LinhaDaFila[];

  const aOlhar = new Set<LinhaDaFila>();
  const porAgenda = new Map<string, LinhaDaFila[]>();
  for (const l of linhas) {
    // Em conflito, ou há um dia sem conferência completa (o que o lote não vê,
    // como o e-mail de um colega convidado): um a um.
    const emLote =
      l.state === "synced" &&
      l.event_id &&
      l.base_starts_at &&
      l.base_ends_at &&
      l.synced_at &&
      agora.getTime() - Date.parse(l.synced_at) < DIA_MS;
    if (!emLote) {
      aOlhar.add(l);
      continue;
    }
    const chave = JSON.stringify([l.organization_id, l.connection_id, l.external_calendar_id]);
    porAgenda.set(chave, [...(porAgenda.get(chave) ?? []), l]);
  }

  for (const grupo of porAgenda.values()) {
    const { organization_id: org, connection_id, external_calendar_id } = grupo[0]!;
    const inicio = Math.min(...grupo.map((l) => Date.parse(l.base_starts_at!))) - DIA_MS;
    const cabe = grupo.filter((l) => Date.parse(l.base_ends_at!) - inicio < JANELA_MAXIMA_MS);
    for (const l of grupo) if (!cabe.includes(l)) aOlhar.add(l);
    if (!cabe.length) continue;
    const fim = Math.max(...cabe.map((l) => Date.parse(l.base_ends_at!))) + DIA_MS;

    // Só adia quem continua vencido: mudança feita durante a rodada (o gatilho
    // põe o horário de agora) não é empurrada para depois.
    const adiar = async (itens: readonly LinhaDaFila[], ms: number) => {
      for (let n = 0; n < itens.length; n += IDS_POR_VEZ) {
        const { error } = await db
          .from("calendar_appointment_outlook")
          .update({ next_attempt_at: new Date(agora.getTime() + ms).toISOString() })
          .eq("organization_id", org)
          .eq("connection_id", connection_id)
          .in(
            "appointment_id",
            itens.slice(n, n + IDS_POR_VEZ).map((l) => l.appointment_id),
          )
          .lte("next_attempt_at", agora.toISOString());
        if (error) semFila(error.code);
      }
    };

    let conexao: ConexaoDaMicrosoft | null = null;
    try {
      const lida = await db
        .from("calendar_connections")
        .select(COLUNAS_DA_CONEXAO)
        .eq("organization_id", org)
        .eq("id", connection_id)
        .eq("status", "healthy")
        .single();
      if (lida.error) throw lida.error;
      conexao = lida.data as unknown as ConexaoDaMicrosoft;
      const graph = graphDaMicrosoft(await acessoValido(db, app, conexao, deps), deps.buscar);
      const la = new Map<string, EventoDaJanela>(
        (
          await graph.publicadosNaJanela(
            external_calendar_id,
            new Date(inicio).toISOString(),
            new Date(fim).toISOString(),
          )
        ).map((e) => [e.id, e]),
      );
      const iguais = cabe.filter((l) => igualAoAcertado(la.get(l.event_id!), l));
      // Sumiu da janela, mudou ou veio ilegível: quem decide é a leitura individual.
      for (const l of cabe) if (!iguais.includes(l)) aOlhar.add(l);
      await adiar(iguais, INTERVALO_MS);
    } catch (erro) {
      // Agenda cheia demais para uma leitura só: um a um.
      if (erro instanceof ErroDoGraph && erro.status === 413) {
        for (const l of cabe) aOlhar.add(l);
        continue;
      }
      logger.warn("[agenda.microsoft.publicacao] agenda não foi conferida", {
        connection_id,
        status: erro instanceof ErroDoGraph ? erro.status : null,
      });
      if (erro instanceof PrecisaReconectar && conexao) await marcarParaReconectar(db, conexao);
      await adiar(cabe, RECUO_MS);
      contar(org, "falhas");
    }
  }

  // Na ordem da fila: o que não couber continua vencido e é o próximo.
  await umAUm(linhas.filter((l) => aOlhar.has(l)).slice(0, LOTE_INDIVIDUAL));
  return efeitos;
}

function igualAoAcertado(evento: EventoDaJanela | undefined, l: LinhaDaFila): boolean {
  if (!evento) return false;
  try {
    const lado = ladoDoOutlook(evento);
    return (
      lado !== null &&
      Date.parse(lado.inicio) === Date.parse(l.base_starts_at!) &&
      Date.parse(lado.fim) === Date.parse(l.base_ends_at!)
    );
  } catch {
    return false;
  }
}
