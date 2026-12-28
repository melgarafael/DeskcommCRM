import { rastrearAtendimento } from "./atendimento";
import { seguirRotinaDaEntrada } from "./catalogo/rotina-da-entrada";
import { investigarEncadeamento } from "./catalogo/encadeamento-da-entrada";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { erroTecnicoConhecido } from "@/lib/automation/resultado-para-recibo";
import { relogio } from "./horario";
import { requireRole } from "@/lib/auth/require-role";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { lerEstadoDoCanal } from "@/lib/channels/estado";
import type { Database } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/server";

export const pedidoDeInvestigacao = z.strictObject({
  alvo: z.enum(["regra", "conexao","rotina"]),
  nome: z.string().trim().min(2).max(200).nullable(),
});

export type Referencia = {
  abrirEmOutraAba?: boolean;
  nome: string;
  href: string;
  estado?: string;
  em?: string | null;
  motivos?: { ordem: number; codigo: string }[];
};
type Contexto = {
  org: string;
  usuario: string;
  requestId: string;
  caminho: string;
  conversa: string | null;
  fuso?: string;
  referencia: (fonte: Referencia) => void;
};

const envio = z.enum(["send_whatsapp_message", "send_ai_message", "request_satisfaction"]);
const situacoes = z.enum(["success", "partial", "failed", "adiado"]);
const estados = {
  success: "Execução concluída",
  partial: "Execução parcial",
  failed: "Execução sem sucesso",
  adiado: "Execução adiada",
};
const motivo = z.string().refine(erroTecnicoConhecido).nullable().catch(null);
// O recibo antigo pode conter texto livre, URLs e dados do cliente.
// Só saem daqui estados e motivos reconhecidos, nunca o objeto bruto.
const acao = z.object({
  type: z.union([envio,z.literal("add_tag"),z.literal("create_task")]).nullable().catch(null),
  status: z.enum(["success", "skipped", "failed", "postponed"]).nullable().catch(null),
  error: motivo,
  detail: z.object({ reason: motivo, error_code: motivo, code: motivo }).nullable().catch(null),
});
function resumir(resultado: unknown, indice: number) {
  const leitura = acao.safeParse(resultado);
  if (!leitura.success) return { ordem: indice + 1, estado: "desconhecido" };
  const { type, status, detail, error } = leitura.data;
  return {
    ordem: indice + 1,
    tipo: type,
    estado: status,
    motivo: detail?.reason ?? detail?.error_code ?? error ?? detail?.code ?? null,
  };
}

const emTela = /^\/app\/webhooks\/automacoes\/([^/]+)\/?$/;
const indisponivel = { estado: "consulta_indisponivel" };
const restrito = { estado: "acesso_restrito" };
const trecho = (nome: string) => "%" + nome.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
async function leitorAutorizado(
  c: Contexto,
  resource: "ai_runs"|"agenda"|"contacts"|"followup_enrollments"|"automation_rules" | "channel_sessions" | "conversations" | "crm_leads" | "crm_tasks",
) {
  const acesso = await requireRole(resource === "channel_sessions" ? "admin" : resource === "followup_enrollments"||resource==="agenda"?"viewer":"manager", {
    resource,
    requestId: c.requestId,
  });
  return acesso.ok && acesso.org.orgId === c.org && acesso.user.id === c.usuario ? acesso.user : null;
}

async function conexao(
  db: SupabaseClient<Database>,
  c: Contexto,
  id: string | null,
  nome: string | null,
) {
  if (!id && !nome) return { estado: "sem_vinculo_explicito" };
  if (!(await leitorAutorizado(c, "channel_sessions"))) return { ...restrito, papel_minimo: "admin" };
  const busca = db
    .from("channel_sessions")
    .select("display_name,status,metadata,last_status_change_at,last_health_check_at")
    .eq("organization_id", c.org)
    .is("archived_at", null)
    .in("provider", [...PROVIDERS_DE_MENSAGEM]);
  const { data, error } = await (
    id ? busca.eq("id", id) : busca.ilike("display_name", trecho(nome!))
  ).limit(2);
  if (error) return indisponivel;
  if (data.length > 1) return { estado: "varias_conexoes_refine_o_nome" };
  const canal = data[0];
  if (!canal) return { estado: "nenhuma_conexao_visivel" };
  const estado = lerEstadoDoCanal(canal.status).rotulo;
  const desativada = canalDesativado(canal.metadata);
  c.referencia({
    nome: canal.display_name?.slice(0, 200) || "Conexões",
    href: "/app/connections",
    estado: desativada ? "Canal desativado" : estado,
  });
  return {
    transporte_registrado: estado,
    desativada,
    ultima_mudanca_do_transporte: canal.last_status_change_at,
    ultima_verificacao: canal.last_health_check_at,
  };
}

export async function historico(
  db: SupabaseClient<Database>,
  c: Contexto,
  regra: string,
  contato: string | null,
  fonte: Referencia,
  hora: Intl.DateTimeFormat,
  eventoId?: string,
  eventoDoNegocio?: "lead.created" | "lead.stage_changed",
) {
  const execucoes = db
    .from("automation_rule_runs")
    .select(
      "created_at,status,actions_result,contact_id,contacts:contact_id(is_personal,organization_id)",
    )
    .eq("organization_id", c.org)
    .eq("rule_id", regra);
  if (eventoId) execucoes.eq("event_id", eventoId);
  const { data, error } = await (contato ? execucoes.eq("contact_id", contato) : execucoes)
    .order("created_at", { ascending: false })
    .limit(eventoId ? 2 : 1)
    .maybeSingle();
  if (error) return indisponivel;
  if (!data) return { estado: "sem_execucao_visivel_neste_escopo" };
  if (
    (contato && data.contact_id !== contato) ||
    (data.contact_id &&
      (data.contacts?.is_personal !== false || data.contacts.organization_id !== c.org))
  )
    return restrito;
  const status = situacoes.safeParse(data.status);
  const estado = status.success ? estados[status.data] : "Situação desconhecida";
  const resultados = Array.isArray(data.actions_result) ? data.actions_result : [];
  const primeiros = resultados.slice(0, 12).map(resumir);
  const motivos = primeiros.flatMap((r) =>
    r.motivo ? [{ ordem: r.ordem, codigo: r.motivo }] : [],
  );
  let tarefasDaEtapa;
  if (eventoId && primeiros.some(r=>r.tipo==="create_task") && await leitorAutorizado(c,"crm_leads") && await leitorAutorizado(c,"crm_tasks")) {
    const { conferirTarefasDaEtapa }=await import("./catalogo/tarefas-da-etapa");
    tarefasDaEtapa=await conferirTarefasDaEtapa(db,c.org,eventoId,data.contact_id,resultados.slice(0,12),eventoDoNegocio);
  }
  c.referencia({ ...fonte, estado, em: data.created_at, motivos });
  return {
    estado,
    criada_em: hora.format(new Date(data.created_at)),
    fuso: hora.resolvedOptions().timeZone,
    total_de_resultados: resultados.length,
    primeiros_resultados: primeiros,
    ...(tarefasDaEtapa && {tarefas_da_etapa:tarefasDaEtapa}),
  };
}

const envioConfigurado = z.object({
  type: envio,
  config: z.object({ channel_session_id: z.uuid() }),
});
export async function investigar(c: Contexto, pedido: z.infer<typeof pedidoDeInvestigacao>) {
  try {
    const { alvo, nome } = pedido;
    if (nome?.includes("*")) return { estado: "refine_o_nome" };
    const id = z.uuid().safeParse(emTela.exec(c.caminho)?.[1]);
    if (alvo === "regra" && !nome && !id.success) return { estado: "pergunte_o_nome_da_regra" };
    const db: SupabaseClient<Database> = await createClient();
    if (alvo === "rotina") {
      const conversa = c.conversa;
      if (c.caminho !== "/app/inbox" || !conversa)
        return { estado: "selecione_a_conversa_na_inbox" };
      if (!(await leitorAutorizado(c, "conversations"))) return restrito;
      const agente = !!(await leitorAutorizado(c, "ai_runs"));
      return await rastrearAtendimento(db, c.org, conversa, agente, async (mensagem, contato) => {
        if (!(await leitorAutorizado(c, "automation_rules"))) return restrito;
        return seguirRotinaDaEntrada(
          db,
          c.org,
          conversa,
          contato,
          mensagem,
          !!(await leitorAutorizado(c,"followup_enrollments")),
          c.referencia,
          (recurso) => leitorAutorizado(c,recurso).then(Boolean),
          async (entradas) => {
            const [contatos, negocios] = await Promise.all([
              leitorAutorizado(c, "contacts"),
              leitorAutorizado(c, "crm_leads"),
            ]);
            return investigarEncadeamento(
              {
                db,
                org: c.org,
                contato,
                permissoes: { agente, contatos:!!contatos, negocios:!!negocios },
                acessoAoRecibo: (recurso) => leitorAutorizado(c,recurso).then(Boolean),
              },
              conversa,
              mensagem,
              entradas,
              c.referencia,
            );
          },
        );
      });
    }

    let contato: string | null = null;
    let canal: string | null = null;
    if (c.caminho === "/app/inbox" && c.conversa) {
      if (!(await leitorAutorizado(c, "conversations"))) return restrito;
      const { data, error } = await db
        .from("conversations")
        .select(
          "contact_id,channel_session_id,contacts:contact_id!inner(is_personal,organization_id)",
        )
        .eq("organization_id", c.org)
        .eq("id", c.conversa)
        .eq("contacts.is_personal", false)
        .maybeSingle();
      if (error) return indisponivel;
      if (
        !data?.contact_id ||
        data.contacts?.is_personal !== false ||
        data.contacts.organization_id !== c.org
      )
        return restrito;
      contato = data.contact_id;
      canal = data.channel_session_id;
    }
    if (alvo === "conexao")
      return {
        origem: nome ? "busca_por_nome" : "canal_da_conversa",
        conexao: await conexao(db, c, nome ? null : canal, nome),
      };
    const leitor = await leitorAutorizado(c, "automation_rules");
    if (!leitor) return restrito;
    const regras = db
      .from("automation_rules")
      .select("id,name,actions,is_active,updated_at")
      .eq("organization_id", c.org);
    const { data, error } = await (
      nome ? regras.ilike("name", trecho(nome)) : regras.eq("id", id.data!)
    ).limit(2);
    if (error) return indisponivel;
    if (data.length > 1) return { estado: "varias_regras_refine_o_nome" };
    const regra = data[0];
    if (!regra) return { estado: "nenhuma_regra_visivel" };
    const fonte = { nome: regra.name.slice(0, 200), href: "/app/webhooks/automacoes/" + regra.id };
    c.referencia({ ...fonte, estado: regra.is_active ? "Regra ativa" : "Regra pausada" });
    const ids = new Set<string>();
    for (const item of Array.isArray(regra.actions) ? regra.actions : []) {
      const envio = envioConfigurado.safeParse(item);
      if (envio.success) ids.add(envio.data.config.channel_session_id);
    }
    const unica = [...ids][0];
    return {
      origem: nome ? "busca_por_nome" : "regra_aberta",
      ativa_agora: regra.is_active,
      atualizada_em: regra.updated_at,
      escopo: contato ? "mesmo_contato_sem_prova_de_vinculo_com_a_mensagem" : "regra_em_geral",
      ultima_execucao_criada: await historico(db, c, regra.id, contato, fonte, relogio(c.fuso, leitor.idioma)),
      conexao_explicita_nas_acoes_atuais:
        ids.size > 1 ? { estado: "varias_conexoes" } : await conexao(db, c, unica ?? null, null),
      mesma_conexao_da_conversa: canal && ids.size === 1 ? unica === canal : null,
    };
  } catch {
    return indisponivel;
  }
}
