import "server-only";
import { turnosDaConversa } from "./turnos-da-conversa";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { randomUUID } from "node:crypto";
import { acesso, Impedimento, mudou, termo, type ContextoPlano } from "./preparar-plano";
import { chaveDoPasso } from "../assinatura-do-plano";
import { conversaVisivel } from "./fila-do-operador";
import {
  listarModelosDeMensagem,
  preencherModeloDeMensagem,
} from "@/lib/operacao/modelos-de-mensagem";
import { getQueueStatus } from "@/lib/routing/queue";
import { carregarRosterDeAtendimento, podeAssumirAgora } from "@/lib/escalacao/atendentes";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ConsultaAtendimento, PassoInbox } from "./apoio-inbox-schema";

type Rascunho = Extract<PassoInbox["efeito"], { acao: "rascunho_inbox" }>;
type Modelo = NonNullable<Rascunho["modelo"]>;
export function fontesInbox(
  conversas: Set<string>,
  casos: Map<string, string>,
  selecionada: string | null,
) {
  return {
    conversas,
    casos,
    selecionada,
    modelos: new Map<string, Omit<Modelo, "valores">>(),
    preenchimentos: new Map<string, { conversa: string; texto: string; modelo: Modelo }>(),
  };
}
export type FontesInbox = ReturnType<typeof fontesInbox>;
const negado = "Sem permissão para esta operação.";
export function exigir(ok: unknown, motivo = mudou): asserts ok {
  if (!ok) throw new Impedimento(motivo);
}
export function idDaConversa(f: FontesInbox, conversa: string) {
  const id = conversa === "selecionada" ? f.selecionada : conversa;
  exigir(id && f.conversas.has(id), "Selecione a conversa na Inbox ou consulte a lista primeiro.");
  return id;
}
export async function alvoInbox(c: ContextoPlano, id: string) {
  const v = await conversaVisivel(c, id);
  exigir(!v.is_group && v.contact_id, "Escolha uma conversa individual.");
  return {
    id,
    contatoId: v.contact_id,
    pessoa: nomeDoContato(v.contacts) ?? v.channel,
    canal: v.channel,
    versao: v.updated_at,
    revisao: v.service_revision,
    entrada: v.last_inbound_at,
  };
}
export async function detalhesCaso(c: ContextoPlano, conversa: string, caso: string) {
  await acesso(c, "agent_cases");
  const { data: x } = await c.db
    .from("agent_cases")
    .select("title,blocker,summary,status,opened_at,closed_at,updated_at")
    .eq("organization_id", c.org)
    .eq("conversation_id", conversa)
    .eq("id", caso)
    .maybeSingle()
    .throwOnError();
  exigir(x, "Confira o chamado desta conversa.");
  const { data: eventos } = await c.db
    .from("agent_case_events")
    .select("id,created_at,kind,actor_kind,human_action,body")
    .eq("organization_id", c.org)
    .eq("case_id", caso)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(21)
    .throwOnError();
  return { caso: x, ultimo: eventos[0]?.id ?? null, eventos };
}
const deps = (c: ContextoPlano) => ({
  organizationId: c.org,
  supabase: c.db,
  actor: { type: "user" as const, id: c.usuario },
  requestId: c.requestId,
});
async function modelos(c: ContextoPlano) {
  await acesso(c, "message_templates");
  const lista = await listarModelosDeMensagem(deps(c), { incluirPessoais: false });
  return lista
    .filter((x) => x.compartilhado)
    .map((x) => ({
      ...x,
      versao: chaveDoPasso(c.org, "resposta_compartilhada", [x.id, x.titulo, x.corpo]),
    }));
}
export async function preencher(c: ContextoPlano, m: Modelo, contato: string) {
  const atual = (await modelos(c)).find((x) => x.id === m.id);
  exigir(atual?.versao === m.versao);
  exigir(
    new Set(m.valores.map((x) => x.chave)).size === m.valores.length,
    "Informe cada valor uma vez.",
  );
  await acesso(c, "contacts");
  const r = await preencherModeloDeMensagem(deps(c), {
    templateId: m.id,
    contactId: contato,
    valores: Object.fromEntries(m.valores.map((x) => [x.chave, x.valor])),
  });
  return { texto: r.texto, lacunas: r.lacunas };
}
function atendenteDaConversa(v: {
  assigned_to_user_id: string | null;
  assigned_to_user_name: string | null;
}) {
  if (!v.assigned_to_user_id) return null;
  return v.assigned_to_user_name?.trim() || "Atendente atribuído, nome indisponível";
}
export function telaInbox(q: ConsultaAtendimento) {
  if (q.fonte === "caso" || q.fonte === "casos_da_conversa") return "/app/ai/cases";
  if (q.fonte === "respostas" || q.fonte === "preencher") return "/app/templates";
  return "/app/inbox";
}
export async function consultarApoio(
  c: ContextoPlano,
  q: ConsultaAtendimento,
  telas: readonly string[],
  f: FontesInbox,
) {
  exigir(telas.includes(telaInbox(q)), negado);
  if (q.fonte === "respostas") {
    const lista = await modelos(c);
    return {
      parcial: lista.length > 40,
      respostas: lista.slice(0, 40).map((x) => {
        const modelo = randomUUID();
        f.modelos.set(modelo, { id: x.id, titulo: x.titulo, versao: x.versao });
        return {
          modelo,
          titulo: x.titulo,
          atalho: x.atalho,
          variaveis: x.variaveis,
          previa: x.corpo.slice(0, 250),
        };
      }),
    };
  }
  exigir(telas.includes("/app/inbox"), negado);
  await acesso(c, "conversations");
  if (q.fonte === "fila" || q.fonte === "disponiveis") {
    const agora = new Date();
    exigir(telas.includes("/app/team"), negado);
    await acesso(c, "team");
    if (q.fonte === "fila") {
      const r = await getQueueStatus(c.db, c.org, agora, true);
      return {
        na_fila: r.queue_size,
        espera_media_segundos: r.avg_wait_seconds,
        elegiveis: r.online_eligible_count,
      };
    }

    const admin = createAdminClient();
    const lista = await carregarRosterDeAtendimento(admin, c.org, agora);
    const aptos = lista.filter((a) => podeAssumirAgora(a, agora));
    const nomes = await nomesDosAtendentesCom(
      admin,
      c.org,
      aptos.map((a) => a.userId),
    );
    return {
      agora: agora.toISOString(),
      total: aptos.length,
      atendentes: aptos.slice(0, 50).map((a) => ({
        nome: nomes.get(a.userId) ?? null,
        presente: a.presente,
        carga: a.cargaAtual,
        capacidade: a.capacidadeSemLimite ? null : a.capacidade,
      })),
      parcial: aptos.length > 50,
    };
  }
  if ("pessoa" in q) {
    const base = () => {
      const b = c.db
        .from("conversations")
        .select(
          "id,status,channel,assigned_to_user_id,assigned_to_user_name,last_message_at,contacts:contacts!contact_id!inner(name,display_name)",
          q.fonte === "contar" ? { count: "exact", head: true } : {},
        )
        .eq("organization_id", c.org)
        .eq("contacts.organization_id", c.org)
        .eq("is_group", false)
        .eq("contacts.is_personal", false)
        .eq("contacts.is_anonymized", false)
        .is("contacts.is_merged_into", null);
      if (q.pessoa) b.ilike("contacts.name", termo(q.pessoa));
      if (q.situacao) b.eq("status", q.situacao);
      return b;
    };
    if (q.fonte === "contar") {
      const { count } = await base().throwOnError();
      exigir(count !== null, "Não foi possível conferir o total.");
      return { total: count, escopo: "Conversas individuais visíveis com contato comercial." };
    }
    const { data } = await base()
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id")
      .limit(21)
      .throwOnError();
    return {
      parcial: data.length > 20,
      conversas: data.slice(0, 20).map((v) => {
        f.conversas.add(v.id);
        return {
          conversa: v.id,
          pessoa: nomeDoContato(v.contacts),
          canal: v.channel,
          situacao: v.status,
          atendente: atendenteDaConversa(v),
          ultima: v.last_message_at,
        };
      }),
    };
  }
  exigir("conversa" in q);
  const id = idDaConversa(f, q.conversa);
  const v = await conversaVisivel(c, id);
  exigir(v.contact_id && !v.is_group, "Escolha uma conversa individual.");
  if (q.fonte === "conversa") {
    return {
      conversa: id,
      canal: v.channel,
      pessoa: nomeDoContato(v.contacts),
      situacao: v.status,
      comando: v.comando_da_conversa,
      atendente: atendenteDaConversa(v),
      aguarda_desde: v.awaiting_since,
      ultima_entrada: v.last_inbound_at,
      ultima_saida: v.last_outbound_at,
    };
  }
  if (q.fonte === "turnos_da_ia") return turnosDaConversa(c, id, v.contact_id);
  if (q.fonte === "historico") {
    await acesso(c, "messages");
    const { data } = await c.db
      .from("messages")
      .select("sent_at,sent_via,direction,type,body,status")
      .eq("organization_id", c.org)
      .eq("conversation_id", id)
      .is("revoked_at", null)
      .in("direction", ["inbound", "outbound"])
      .order("sent_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(21)
      .throwOnError();
    return {
      parcial: data.length > 20,
      mensagens: data
        .slice(0, 20)
        .reverse()
        .map((m) => ({
          em: m.sent_at,
          via: m.sent_via,
          direcao: m.direction,
          tipo: m.type,
          situacao: m.status,
          texto: m.type === "text" ? m.body?.slice(0, 500) : null,
          recortada: (m.body?.length ?? 0) > 500,
        })),
    };
  }
  if (q.fonte === "casos_da_conversa") {
    await acesso(c, "agent_cases");
    const { data } = await c.db
      .from("agent_cases")
      .select("id,title,status,opened_at")
      .eq("organization_id", c.org)
      .eq("conversation_id", id)
      .order("opened_at", { ascending: false })
      .order("id")
      .limit(21)
      .throwOnError();
    return {
      parcial: data.length > 20,
      casos: data.slice(0, 20).map((x) => {
        f.casos.set(x.id, id);
        return {
          caso: x.id,
          conversa: id,
          titulo: x.title,
          estado: x.status,
          aberto_em: x.opened_at,
        };
      }),
    };
  }
  if (q.fonte === "caso") {
    exigir(f.casos.get(q.caso) === id, "Localize o caso nesta conversa antes de consultar.");
    const { caso: x, eventos } = await detalhesCaso(c, id, q.caso);
    return {
      titulo: x.title,
      estado: x.status,
      resumo: x.summary?.slice(0, 500),
      bloqueio: x.blocker,
      aberto_em: x.opened_at,
      encerrado_em: x.closed_at,
      parcial: eventos.length > 20,
      eventos: eventos
        .slice(0, 20)
        .reverse()
        .map((e) => ({
          em: e.created_at,
          tipo: e.kind,
          autor: e.actor_kind,
          decisao: e.human_action,
          nota: e.body?.slice(0, 500),
        })),
    };
  }
  exigir(q.fonte === "preencher");
  const base = f.modelos.get(q.modelo);
  exigir(base, "Liste as respostas compartilhadas primeiro.");
  const modelo = { ...base, valores: q.valores };
  const r = await preencher(c, modelo, v.contact_id);
  const preenchimento = r.lacunas.length || r.texto.length > 4096 ? null : randomUUID();
  if (preenchimento) f.preenchimentos.set(preenchimento, { conversa: id, texto: r.texto, modelo });
  return { ...r, texto: r.texto.slice(0, 4096), preenchimento, recortado: r.texto.length > 4096 };
}
