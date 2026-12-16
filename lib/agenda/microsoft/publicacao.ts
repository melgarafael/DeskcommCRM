/**
 * UM compromisso e o evento dele no Outlook: lê os dois lados, decide
 * (`reconciliacao.ts`) e executa.
 *
 * Roda com service role: TODA consulta filtra `organization_id`.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { emailsDosConvidadosDaEquipe } from "@/lib/agenda/google/convidados-da-equipe";
import { emitirMudancaVindaDoGoogle } from "@/lib/agenda/google/mudanca-vinda-do-google";
import { logger } from "@/lib/logger";

import type { AppDaMicrosoft } from "./config";
import {
  assinaturaDoCompromisso,
  corpoDoEventoNovo,
  linkDoTeams,
  mudancaDoEvento,
  type CompromissoParaOutlook,
} from "./escrita";
import { ErroDoGraph, graphDaMicrosoft, type EventoPublicado } from "./graph";
import { temPermissaoDeEscrita } from "./oauth";
import { decidir, type BaseSincronizada, type Decisao, type LadoDoCrm, type LadoDoOutlook } from "./reconciliacao";
import {
  acessoValido,
  COLUNAS_DA_CONEXAO,
  frase,
  marcarParaReconectar,
  PrecisaReconectar,
  type ConexaoDaMicrosoft,
} from "./sync";

const TRAVA_MS = 2 * 60_000;
const INTERVALO_MS = 5 * 60_000;
const RECUO_MS = 15 * 60_000;
const DIA_MS = 24 * 60 * 60_000;

export interface ItemDaFila {
  organization_id: string;
  appointment_id: string;
  user_id: string;
  connection_id: string;
  external_calendar_id: string;
}

export type Desfecho = "processado" | "inalterado" | "ocupado" | "conflito" | "falha";

interface Vinculo {
  connection_id: string;
  external_calendar_id: string;
  transaction_id: string;
  event_id: string | null;
  ical_uid: string | null;
  base_starts_at: string | null;
  base_ends_at: string | null;
  base_text_hash: string | null;
  base_guest_hash: string | null;
  state: "pending" | "synced" | "conflict" | "removed";
  resolution: "crm" | "outlook" | null;
}

interface Compromisso {
  id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  status: LadoDoCrm["situacao"];
  revision: number;
  owner_user_id: string | null;
  contact_id: string | null;
  updated_at: string;
  guest_email: string | null;
  team_guest_user_ids: string[] | null;
  location_kind: string;
  location_details: string | null;
  meeting_url: string | null;
}

const COLUNAS_DO_COMPROMISSO =
  "id,title,description,starts_at,ends_at,time_zone,status,revision,owner_user_id,contact_id,guest_email,team_guest_user_ids,location_kind,location_details,meeting_url,updated_at";

const instante = (texto: string) =>
  new Date(/(Z|[+-]\d{2}:\d{2})$/.test(texto) ? texto : `${texto}Z`).toISOString();

/** Evento ilegível LANÇA: tratá-lo como excluído cancelaria o compromisso. */
export function ladoDoOutlook(evento: EventoPublicado | null): LadoDoOutlook {
  if (!evento || evento.isCancelled) return null;
  const inicio = evento.start?.dateTime;
  const fim = evento.end?.dateTime;
  if (!inicio || !fim) throw new ErroDoGraph(502);
  return { inicio: instante(inicio), fim: instante(fim) };
}

/**
 * O que a pessoa escolheu diante do conflito vira a decisão. "CRM" reescreve o
 * evento inteiro (ou cria de novo, se foi excluído); "Outlook" traz o que está lá.
 */
export function decisaoDaEscolha(
  escolha: "crm" | "outlook",
  crm: LadoDoCrm,
  outlook: LadoDoOutlook,
): Decisao {
  if (escolha === "outlook") {
    if (crm.situacao === "cancelled") return { acao: "encerrar" };
    return outlook
      ? { acao: "aplicar_remarcacao", horario: outlook }
      : { acao: "aplicar_cancelamento" };
  }
  if (crm.situacao === "cancelled") return outlook ? { acao: "remover" } : { acao: "encerrar" };
  return outlook
    ? { acao: "atualizar", mudou: { horario: true, texto: true, convidados: true } }
    : { acao: "criar" };
}

async function compromissoParaOutlook(
  db: SupabaseClient,
  org: string,
  a: Compromisso,
): Promise<CompromissoParaOutlook> {
  let contato: { email: string | null; name: string | null } | null = null;
  if (a.contact_id) {
    const { data, error } = await db
      .from("contacts")
      .select("email,name,is_anonymized")
      .eq("organization_id", org)
      .eq("id", a.contact_id)
      .maybeSingle();
    // Sem saber quem é o contato não se escreve nada: o convite iria incompleto
    // ou, pior, para quem pediu para ser esquecido.
    if (error || !data || data.is_anonymized) throw error ?? new Error("contato_indisponivel");
    contato = data;
  }
  const equipe = a.team_guest_user_ids?.length
    ? await emailsDosConvidadosDaEquipe(db, org, a.team_guest_user_ids)
    : [];
  return {
    titulo: a.title,
    descricao: a.description,
    inicio: a.starts_at,
    fim: a.ends_at,
    situacao: a.status === "pending" ? "pending" : "confirmed",
    // No Teams o link nasce da própria criação do evento: usá-lo como local
    // mudaria o texto a cada volta e o evento seria reescrito sem necessidade.
    local: a.location_kind === "microsoft_teams" ? a.location_details : a.meeting_url || a.location_details,
    comReuniaoNoTeams: a.location_kind === "microsoft_teams",
    emailDoContato: contato?.email,
    nomeDoContato: contato?.name,
    emailDoConvidado: a.guest_email,
    equipe,
  };
}

export async function publicarNoOutlook(
  db: SupabaseClient,
  app: AppDaMicrosoft,
  item: ItemDaFila,
  deps: { agora?: Date; buscar?: typeof fetch } = {},
): Promise<Desfecho> {
  const agora = deps.agora ?? new Date();
  const org = item.organization_id;
  const daqui = (ms: number) => new Date(agora.getTime() + ms).toISOString();
  const noVinculo = () => db.from("calendar_appointment_outlook");

  const criado = await noVinculo().upsert(
    {
      organization_id: org,
      appointment_id: item.appointment_id,
      connection_id: item.connection_id,
      external_calendar_id: item.external_calendar_id,
    },
    { onConflict: "organization_id,appointment_id", ignoreDuplicates: true },
  );
  const naoTravou = (code: string | undefined): Desfecho => {
    logger.warn("[agenda.microsoft.publicacao] vínculo indisponível", {
      appointment_id: item.appointment_id,
      code,
    });
    return "falha";
  };
  if (criado.error) return naoTravou(criado.error.code);

  // A trava é um UPDATE condicional: duas rodadas não escrevem o mesmo evento.
  const travado = await noVinculo()
    .update({ claim_until: daqui(TRAVA_MS) })
    .eq("organization_id", org)
    .eq("appointment_id", item.appointment_id)
    .or(`claim_until.is.null,claim_until.lt.${agora.toISOString()}`)
    .select(
      "connection_id,external_calendar_id,transaction_id,event_id,ical_uid,base_starts_at,base_ends_at,base_text_hash,base_guest_hash,state,resolution",
    )
    .maybeSingle();
  if (travado.error) return naoTravou(travado.error.code);
  if (!travado.data) return "ocupado";
  const vinculo = travado.data as Vinculo;

  const soltar = async (valores: Record<string, unknown>) => {
    const { error } = await noVinculo()
      .update({ claim_until: null, next_attempt_at: daqui(INTERVALO_MS), ...valores })
      .eq("organization_id", org)
      .eq("appointment_id", item.appointment_id);
    if (error) throw error;
  };

  /** Grava no vínculo sem soltar a trava. */
  const anotar = async (valores: Record<string, unknown>) => {
    const { error } = await noVinculo()
      .update(valores)
      .eq("organization_id", org)
      .eq("appointment_id", item.appointment_id);
    if (error) throw error;
  };
  /** Uma leitura pode ter espelhado o evento antes de o vínculo conhecê-lo. */
  const tirarDoEspelho = async (icalUid: string | null | undefined) => {
    if (!icalUid) return;
    const { error } = await db
      .from("calendar_external_events")
      .delete()
      .eq("organization_id", org)
      .eq("ical_uid", icalUid);
    if (error) throw error;
  };

  let conexao: (ConexaoDaMicrosoft & { scopes: string[] | null }) | null = null;
  try {
    const [lidoA, lidoC] = await Promise.all([
      db
        .from("calendar_appointments")
        .select(COLUNAS_DO_COMPROMISSO)
        .eq("organization_id", org)
        .eq("id", item.appointment_id)
        .single(),
      db
        .from("calendar_connections")
        .select(`${COLUNAS_DA_CONEXAO},scopes`)
        .eq("organization_id", org)
        .eq("id", vinculo.connection_id)
        .eq("status", "healthy")
        .single(),
    ]);
    if (lidoA.error || lidoC.error) throw lidoA.error ?? lidoC.error;
    const a = lidoA.data as unknown as Compromisso;
    conexao = lidoC.data as unknown as ConexaoDaMicrosoft & { scopes: string[] | null };
    if (!temPermissaoDeEscrita(conexao.scopes ?? [])) {
      await soltar({
        last_error: "Reconecte o Outlook para o CRM poder escrever na sua agenda.",
        next_attempt_at: daqui(RECUO_MS),
      });
      return "falha";
    }
    const graph = graphDaMicrosoft(await acessoValido(db, app, conexao, deps), deps.buscar);

    /**
     * O link do Teams vai para as mesmas colunas do Meet, e é só então que lembrete,
     * tela e agente passam a vê-lo. Sem link na resposta (conta sem Teams), a falha
     * fica registrada em vez de o compromisso esperar para sempre.
     */
    const guardarLinkDoTeams = async (evento: EventoPublicado) => {
      if (a.location_kind !== "microsoft_teams") return;
      const url = linkDoTeams(evento.onlineMeeting?.joinUrl);
      const instanteAtual = agora.toISOString();
      const write = db
        .from("calendar_appointments")
        .update(
          url
            ? {
                meeting_state: "ready",
                meeting_url: url,
                meeting_last_error: null,
                meeting_received_at: instanteAtual,
                meeting_ready_at: instanteAtual,
              }
            : { meeting_state: "failed", meeting_url: null, meeting_last_error: "unsupported" },
        )
        .eq("organization_id", org)
        .eq("id", a.id)
        .eq("owner_user_id", item.user_id)
        .eq("location_kind", "microsoft_teams")
        .neq("status", "cancelled");
      // Preserve edits made after the appointment was read.
      const { error } = await (a.meeting_url === null
        ? write.is("meeting_url", null)
        : write.eq("meeting_url", a.meeting_url));
      if (error) throw error;
    };

    // Base sem evento = a criação foi pedida e a resposta não chegou. Se o evento
    // existe lá, ele é adotado: repetir o pedido só devolveria "duplicado".
    const previousEventId = vinculo.event_id;
    if (!previousEventId && vinculo.base_starts_at && vinculo.base_ends_at) {
      const de = Math.min(Date.parse(vinculo.base_starts_at), agora.getTime()) - 31 * DIA_MS;
      const ate = Math.max(Date.parse(vinculo.base_ends_at), agora.getTime()) + 366 * DIA_MS;
      const achado = (
        await graph.publicadosNaJanela(
          vinculo.external_calendar_id,
          new Date(de).toISOString(),
          new Date(ate).toISOString(),
        )
      ).find((e) => e.transactionId === vinculo.transaction_id);
      if (achado) {
        await guardarLinkDoTeams(achado);
        await anotar({ event_id: achado.id, ical_uid: achado.iCalUId ?? null });
        await tirarDoEspelho(achado.iCalUId);
        vinculo.event_id = achado.id;
        vinculo.ical_uid = achado.iCalUId ?? null;
      }
    }

    // Trocou de responsável: o evento sai da agenda antiga; o vínculo é apagado
    // e a rodada seguinte cria na agenda de quem assumiu.
    if (a.owner_user_id !== conexao.user_id) {
      if (vinculo.event_id) await graph.excluirEvento(vinculo.event_id);
      const { error } = await noVinculo()
        .delete()
        .eq("organization_id", org)
        .eq("appointment_id", a.id);
      if (error) throw error;
      return "processado";
    }

    const vivo = a.status === "pending" || a.status === "confirmed";
    const paraOutlook = vivo ? await compromissoParaOutlook(db, org, a) : null;
    const base: BaseSincronizada | null =
      vinculo.event_id && vinculo.base_starts_at && vinculo.base_ends_at
        ? {
            inicio: vinculo.base_starts_at,
            fim: vinculo.base_ends_at,
            texto: vinculo.base_text_hash ?? "",
            convidados: vinculo.base_guest_hash ?? "",
          }
        : null;
    const assinatura = paraOutlook
      ? assinaturaDoCompromisso(paraOutlook)
      : { texto: base?.texto ?? "", convidados: base?.convidados ?? "" };
    const crm: LadoDoCrm = {
      inicio: a.starts_at,
      fim: a.ends_at,
      situacao: a.status,
      ...assinatura,
    };
    const remote = vinculo.event_id ? await graph.lerEvento(vinculo.event_id) : null;
    const outlook = ladoDoOutlook(remote);
    // Existing events can predate link recovery. Use the event we already fetched.
    if (
      previousEventId && vivo && remote && outlook &&
      a.location_kind === "microsoft_teams" && !a.meeting_url &&
      linkDoTeams(remote.onlineMeeting?.joinUrl)
    ) {
      await guardarLinkDoTeams(remote);
    }
    const decisao =
      vinculo.state === "conflict" && vinculo.resolution
        ? decisaoDaEscolha(vinculo.resolution, crm, outlook)
        : decidir(base, crm, outlook);

    const sincronizado = (horario: { inicio: string; fim: string }, hashes = assinatura) => ({
      base_starts_at: horario.inicio,
      base_ends_at: horario.fim,
      base_text_hash: hashes.texto,
      base_guest_hash: hashes.convidados,
      state: "synced",
      conflict_details: null,
      resolution: null,
      last_error: null,
      synced_at: agora.toISOString(),
      appointment_seen_at: a.updated_at,
    });
    const encerrado = { state: "removed", conflict_details: null, resolution: null, last_error: null };
    const emConflito = async (motivo: string): Promise<Desfecho> => {
      await soltar({
        state: "conflict",
        resolution: null,
        last_error: null,
        appointment_seen_at: a.updated_at,
        // Quem espera a escolha de uma pessoa não precisa ser relido a cada 5 min.
        next_attempt_at: daqui(RECUO_MS),
        conflict_details: { motivo, crm: { inicio: crm.inicio, fim: crm.fim, situacao: crm.situacao }, outlook },
      });
      // Já estava em conflito: não é efeito novo.
      return vinculo.state === "conflict" ? "inalterado" : "conflito";
    };

    switch (decisao.acao) {
      case "nada":
        // Cancelado antes de chegar a existir lá: sai da fila de vez.
        await soltar(
          !vinculo.event_id && a.status === "cancelled"
            ? encerrado
            : {
                appointment_seen_at: a.updated_at,
                last_error: null,
                synced_at: agora.toISOString(),
                // A recovered creation or a resolved conflict can now use batch reconciliation.
                ...(vinculo.state === "conflict" || (vinculo.state === "pending" && base !== null)
                  ? { state: "synced", conflict_details: null, resolution: null }
                  : {}),
              },
        );
        return "inalterado";
      case "registrar":
        await soltar(sincronizado(crm));
        return "processado";
      case "encerrar":
        await soltar(encerrado);
        return "processado";
      case "remover":
        await graph.excluirEvento(vinculo.event_id!);
        await soltar(encerrado);
        return "processado";
      case "conflito":
        return emConflito(decisao.motivo);
      case "criar": {
        // Recriar depois de excluído lá pede chave nova: a antiga já foi gasta.
        const transacao = vinculo.event_id ? randomUUID() : vinculo.transaction_id;
        // ANTES do pedido: se a resposta se perder, a rodada seguinte sabe o que
        // foi enviado e com que chave.
        await anotar({
          transaction_id: transacao,
          event_id: null,
          ical_uid: null,
          base_starts_at: crm.inicio,
          base_ends_at: crm.fim,
          base_text_hash: assinatura.texto,
          base_guest_hash: assinatura.convidados,
        });
        const evento = await graph.criarEvento(
          vinculo.external_calendar_id,
          corpoDoEventoNovo(paraOutlook!, transacao),
        );
        // Until the local link is saved, the transaction ID can recover the already-created event.
        await guardarLinkDoTeams(evento);
        await soltar({
          ...sincronizado(crm),
          transaction_id: transacao,
          event_id: evento.id,
          ical_uid: evento.iCalUId ?? null,
        });
        await tirarDoEspelho(evento.iCalUId);
        return "processado";
      }
      case "atualizar":
        await graph.atualizarEvento(vinculo.event_id!, mudancaDoEvento(paraOutlook!, decisao.mudou));
        await soltar(sincronizado(crm));
        return "processado";
      case "aplicar_remarcacao":
      case "aplicar_cancelamento": {
        const cancelar = decisao.acao === "aplicar_cancelamento";
        const horario = decisao.acao === "aplicar_remarcacao" ? decisao.horario : crm;
        const { data, error } = await db.rpc("fn_microsoft_appointment_apply", {
          p_org: org,
          p_id: a.id,
          p_revision: a.revision,
          p_cancel: cancelar,
          p_start: horario.inicio,
          p_end: horario.fim,
        });
        if (error) throw error;
        const r = data as { applied?: boolean; stale?: boolean; overlap?: boolean };
        if (r.overlap) return emConflito("horario_ocupado");
        if (!r.applied) {
          await soltar({ next_attempt_at: agora.toISOString() });
          return "inalterado";
        }
        // A base guarda os hashes ANTIGOS: texto mudado aqui sai na rodada seguinte.
        await soltar(cancelar ? encerrado : sincronizado(horario, base ?? assinatura));
        await emitirMudancaVindaDoGoogle(
          db,
          org,
          a,
          {
            ...a,
            starts_at: horario.inicio,
            ends_at: horario.fim,
            status: cancelar ? "cancelled" : a.status,
          },
          "outlook",
        );
        return "processado";
      }
    }
  } catch (erro) {
    logger.warn("[agenda.microsoft.publicacao] compromisso não sincronizou", {
      appointment_id: item.appointment_id,
      status: erro instanceof ErroDoGraph ? erro.status : null,
    });
    try {
      if (erro instanceof PrecisaReconectar && conexao) await marcarParaReconectar(db, conexao);
      await soltar({ last_error: frase(erro), next_attempt_at: daqui(RECUO_MS) });
    } catch {
      /* a trava vence sozinha; o diagnóstico não derruba os outros da rodada */
    }
    return "falha";
  }
}
