import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { z } from "zod";
import { consultarTipo, pessoasDaAgenda } from "./responsavel-da-agenda";
import { GET as chamadas } from "@/app/api/v1/calls/route";
import {
  alterarAgendamentoHandler,
  cancelarAgendamentoHandler,
} from "@/app/api/v1/agenda/agendamentos/_handler";
import { prepararFicha } from "./fichas-do-plano";
import { gradeConferida } from "../grade-do-operador";
import { ApiError } from "@/lib/api/types";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { reciboDaOperacao } from "../recibo-do-operador";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import type { leituraAgenda, pedidoAgenda, PassoAgenda } from "./agenda-do-operador-schema";

type Alvo = { titulo: string; inicio_atual: string | null } | { id: string };
const indisponivel =
  "Esse horário está indisponível. Consulte as alternativas para o mesmo responsável.";
const destino = {
  tipos_ativos: "/app/agenda",
  tipo: "/app/agenda",
  agenda_profissional: "/app/agenda",
  agenda_contato: "/app/agenda",
  compromisso: "/app/agenda",
  disponibilidade: "/app/agenda",
  agenda_pessoal: "/app/agenda",
  conexao: "/app/connections",
  telefonia: "/app/calls",
} as const;
async function compromisso(c: ContextoPlano, alvo: Alvo) {
  await acesso(c, "agenda");
  let consulta = c.db
    .from("calendar_appointments")
    .select(
      "id,title,revision,owner_user_id,starts_at,ends_at,time_zone,status,contact_id,event_type_id,authority,service_occurrence_id,service_block,cancellation_reason,contato:contacts!contact_id(is_personal,is_anonymized)",
    )
    .eq("organization_id", c.org);
  if ("id" in alvo) consulta = consulta.eq("id", alvo.id);
  else {
    consulta = consulta.ilike("title", termo(alvo.titulo));
    if (alvo.inicio_atual) consulta = consulta.eq("starts_at", alvo.inicio_atual);
  }
  const { data } = await consulta.limit(2).throwOnError();
  const identificar = "Informe o título e o horário atual de um único compromisso visível.";
  const x = unico(data, identificar);
  if (x.contact_id && (!x.contato || x.contato.is_personal || x.contato.is_anonymized))
    throw new Impedimento(identificar);
  return x;
}
async function nomeDoResponsavel(dono: string) {
  const lista = await pessoasDaAgenda();
  const nome = lista.find((r) => r.user_id === dono)?.display_label;
  if (!nome) throw new Impedimento("Não foi possível conferir o responsável.");
  return nome;
}
async function grade(
  c: ContextoPlano,
  x: Awaited<ReturnType<typeof compromisso>>,
  de: Date,
  ate: Date,
) {
  if (
    !x.event_type_id ||
    !x.owner_user_id ||
    x.service_occurrence_id ||
    x.service_block ||
    x.authority !== "local"
  )
    throw new Impedimento("Confira este compromisso na Agenda do serviço responsável.");
  const r = await gradeConferida(c, {
    eventTypeId: x.event_type_id,
    ownerUserId: x.owner_user_id,
    ignorarAgendamentoId: x.id,
    de,
    ate,
    duracaoMin: (Date.parse(x.ends_at) - Date.parse(x.starts_at)) / 60000,
  });
  return r.slots;
}
export async function consultarAgenda(
  c: ContextoPlano,
  q: z.infer<typeof leituraAgenda>,
  telas: readonly string[],
) {
  const tela = destino[q.area];
  if (!telas.includes(tela) || (q.area === "agenda_contato" && !telas.includes("/app/contacts")))
    throw new Impedimento("Sem permissão para esta operação.");
  if (q.area === "agenda_contato") return { tela, ...(await consultarAgendaDoContato(c, q)) };
  if (q.area === "agenda_profissional")
    return { tela, ...(await consultarTipo(c, q.nome, q, q.responsavel)) };
  if (q.area === "tipo") return { tela, ...(await consultarTipo(c, q.nome, q.periodo)) };
  if (q.area === "tipos_ativos") {
    await acesso(c, "calendar_event_types");
    const { data } = await c.db
      .from("calendar_event_types")
      .select(
        "name,duration_minutes,default_owner_user_id,requires_confirmation,service_enabled,external_provider",
      )
      .eq("organization_id", c.org)
      .eq("is_active", true)
      .order("name")
      .order("id")
      .limit(41)
      .throwOnError();
    const equipe = await pessoasDaAgenda();
    return {
      tela,
      parcial: data.length > 40,
      tipos: data.slice(0, 40).map((x) => ({
        nome: x.name,
        duracao_minutos: x.duration_minutes,
        exige_confirmacao: x.requires_confirmation,
        responsavel:
          equipe.find((p) => p.user_id === x.default_owner_user_id)?.display_label ?? null,
        grade_local: !x.external_provider && !x.service_enabled,
      })),
    };
  }
  if (q.area === "telefonia") {
    await acesso(c, "voice_calls");
    const res = await chamadas(new NextRequest("http://localhost/api/v1/calls?limit=20"));
    if (!res.ok) throw new Impedimento("Não foi possível consultar as chamadas.");
    const lista: {
      direction: string;
      status: string;
      started_at: string;
      answered_at: string | null;
      duration_seconds: number | null;
    }[] = (await res.json()).data;
    return {
      tela,
      chamadas: lista.map(({ direction, status, started_at, answered_at, duration_seconds }) => ({
        direction,
        status,
        started_at,
        answered_at,
        duration_seconds,
      })),
    };
  }
  if (q.area === "conexao") {
    const auth = await requireRole("admin", {
      resource: "channel_sessions",
      requestId: c.requestId,
    });
    if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    const { data } = await c.db
      .from("channel_sessions")
      .select("display_name,status,last_health_check_at,last_status_change_at")
      .eq("organization_id", c.org)
      .is("archived_at", null)
      .ilike("display_name", termo(q.nome))
      .limit(2)
      .throwOnError();
    return {
      tela,
      busca: q.nome,
      conexao:
        data.length === 0
          ? { estado: "nenhuma_conexao_visivel" }
          : data.length > 1
            ? { estado: "varias_conexoes_refine_o_nome" }
            : data[0],
      fonte: "último registro do CRM",
    };
  }
  if (q.area === "agenda_pessoal") {
    await acesso(c, "agenda");
    const { data } = await c.db
      .from("calendar_connections")
      .select("status,last_sync_at")
      .eq("organization_id", c.org)
      .eq("user_id", c.usuario)
      .eq("provider", q.provedor)
      .order("id")
      .limit(21)
      .throwOnError();
    return {
      tela,
      provedor: q.provedor,
      contas: data.slice(0, 20),
      parcial: data.length > 20,
      fonte: "último registro do CRM",
    };
  }
  const x = await compromisso(c, q);
  if (!x.owner_user_id) throw new Impedimento("Não foi possível conferir o responsável.");
  const dados = {
    tela,
    titulo: x.title,
    inicio: x.starts_at,
    fim: x.ends_at,
    fuso: x.time_zone,
    situacao: x.status,
    responsavel: await nomeDoResponsavel(x.owner_user_id),
  };
  if (q.area === "compromisso") return dados;
  const slots = await grade(c, x, new Date(q.de), new Date(q.ate));
  return {
    ...dados,
    livres: slots
      .slice(0, 30)
      .map((s) => ({ inicio: s.inicio.toISOString(), fim: s.fim.toISOString() })),
    parcial: slots.length > 30,
  };
}
async function alteravel(c: ContextoPlano, alvo: Alvo) {
  const x = await compromisso(c, alvo);
  if (
    !x.owner_user_id ||
    !["pending", "confirmed"].includes(x.status) ||
    x.authority !== "local" ||
    x.service_occurrence_id ||
    x.service_block
  )
    throw new Impedimento("Confira este compromisso na Agenda do serviço responsável.");
  return { ...x, owner_user_id: x.owner_user_id };
}
async function novoHorario(
  c: ContextoPlano,
  x: Awaited<ReturnType<typeof alteravel>>,
  inicio: string,
) {
  const de = new Date(inicio);
  if (+de <= Date.now() || +de === Date.parse(x.starts_at)) throw new Impedimento(indisponivel);
  const fim = new Date(+de + Date.parse(x.ends_at) - Date.parse(x.starts_at));
  const slots = await grade(c, x, de, fim);
  if (!slots.some((s) => +s.inicio === +de && +s.fim === +fim)) throw new Impedimento(indisponivel);
  return fim.toISOString();
}
const statusSolicitado = {
  confirmar: "confirmed",
  compareceu: "completed",
  faltou: "no_show",
} as const;
function validarSituacao(
  x: Awaited<ReturnType<typeof alteravel>>,
  acao: PassoAgenda["alteracao"]["acao"],
) {
  if (acao === "confirmar" && x.status !== "pending")
    throw new Impedimento("Este compromisso já está confirmado.");
  if ((acao === "compareceu" || acao === "faltou") && Date.parse(x.starts_at) > Date.now())
    throw new Impedimento(
      "O compromisso ainda não começou. Para liberar a vaga, peça o cancelamento.",
    );
}
export async function proporAgenda(c: ContextoPlano, q: z.infer<typeof pedidoAgenda>) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === q.acao))
    throw new Impedimento("Sem permissão para esta operação.");
  const x = await alteravel(c, q);
  validarSituacao(x, q.acao);
  const p: PassoAgenda = {
    tipo: "compromisso",
    id: x.id,
    operacao: randomUUID(),
    revisao: x.revision,
    titulo: x.title,
    inicio: x.starts_at,
    fim: x.ends_at,
    fuso: x.time_zone,
    dono: x.owner_user_id,
    responsavel: await nomeDoResponsavel(x.owner_user_id),
    alteracao:
      q.acao === "cancelar"
        ? { acao: q.acao, motivo: q.motivo }
        : q.acao === "remarcar"
          ? { acao: q.acao, inicio: q.novo_inicio, fim: await novoHorario(c, x, q.novo_inicio) }
          : { acao: q.acao },
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: x.time_zone,
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
export async function revisarAgenda(c: ContextoPlano, p: PassoAgenda) {
  const x = await alteravel(c, { id: p.id });
  validarSituacao(x, p.alteracao.acao);
  if (
    x.revision !== p.revisao ||
    x.title !== p.titulo ||
    x.owner_user_id !== p.dono ||
    x.time_zone !== p.fuso ||
    Date.parse(x.starts_at) !== Date.parse(p.inicio) ||
    Date.parse(x.ends_at) !== Date.parse(p.fim)
  )
    throw new Impedimento(mudou);
  if (
    p.alteracao.acao === "remarcar" &&
    (await novoHorario(c, x, p.alteracao.inicio)) !== p.alteracao.fim
  )
    throw new Impedimento(mudou);
}
export async function gravarAgenda(c: ContextoPlano, p: PassoAgenda, antes: () => Promise<void>) {
  await revisarAgenda(c, p);
  const auth = await requireRole("manager", { resource: "agenda", requestId: c.requestId });
  if (
    !auth.ok ||
    auth.org.orgId !== c.org ||
    auth.user.id !== c.usuario ||
    (await requireSupportWrite())
  )
    throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  const ctx = {
    organization_id: c.org,
    actor: { type: "user" as const, id: c.usuario, role: auth.org.role },
    requestId: p.operacao,
    aguardarAuditoria: true,
  };
  try {
    if (p.alteracao.acao === "cancelar")
      await cancelarAgendamentoHandler(c.db, ctx, {
        id: p.id,
        revision: p.revisao,
        reason: p.alteracao.motivo,
      });
    else
      await alterarAgendamentoHandler(c.db, ctx, {
        id: p.id,
        revision: p.revisao,
        ...(p.alteracao.acao === "remarcar"
          ? { starts_at: p.alteracao.inicio }
          : { status: statusSolicitado[p.alteracao.acao] }),
      });
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 409, 422].includes(e.status))
      throw new Impedimento(e.code === "agenda_horario_indisponivel" ? indisponivel : mudou);
    throw e;
  }
}
export async function conferirAgenda(c: ContextoPlano, p: PassoAgenda) {
  const x = await compromisso(c, { id: p.id });
  if (
    x.revision <= p.revisao ||
    x.owner_user_id !== p.dono ||
    (p.alteracao.acao === "cancelar"
      ? x.status !== "cancelled" || x.cancellation_reason !== p.alteracao.motivo
      : p.alteracao.acao !== "remarcar"
        ? x.status !== statusSolicitado[p.alteracao.acao] ||
          Date.parse(x.starts_at) !== Date.parse(p.inicio) ||
          Date.parse(x.ends_at) !== Date.parse(p.fim)
        : Date.parse(x.starts_at) !== Date.parse(p.alteracao.inicio) ||
          Date.parse(x.ends_at) !== Date.parse(p.alteracao.fim) ||
          !["pending", "confirmed"].includes(x.status))
  )
    throw new Impedimento(mudou);
  const acao = {
    cancelar: "agenda.appointment_cancelled",
    remarcar: "agenda.appointment_rescheduled",
    confirmar: "agenda.appointment_updated",
    compareceu: "agenda.appointment_outcome_recorded",
    faltou: "agenda.appointment_outcome_recorded",
  }[p.alteracao.acao];
  return reciboDaOperacao(c, p.operacao, "calendar_appointment", acao, p.id);
}

export async function consultarAgendaDoContato(
  c: ContextoPlano,
  q: Extract<z.infer<typeof leituraAgenda>, { area: "agenda_contato" }>,
) {
  await acesso(c, "agenda");
  const intervalo = Date.parse(q.ate) - Date.parse(q.de);
  if (intervalo <= 0 || intervalo > 7 * 86400000)
    throw new Impedimento("Consulte um período de até sete dias.");
  const contato = await prepararFicha(c, { ...q.pessoa, se_ausente: "perguntar" });
  const { data } = await c.db
    .from("calendar_appointments")
    .select("title,starts_at,ends_at,time_zone,status,owner_user_id")
    .eq("organization_id", c.org)
    .eq("contact_id", contato.id)
    .gte("starts_at", q.de)
    .lt("starts_at", q.ate)
    .order("starts_at")
    .limit(31)
    .throwOnError();
  const equipe = await pessoasDaAgenda();
  return {
    compromissos: data.slice(0, 30).map((x) => ({
      titulo: x.title,
      inicio: x.starts_at,
      fim: x.ends_at,
      fuso: x.time_zone,
      situacao: x.status,
      responsavel: equipe.find((p) => p.user_id === x.owner_user_id)?.display_label ?? null,
    })),
    parcial: data.length > 30,
  };
}
