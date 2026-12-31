import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseFollowupGateDb, numerosDosRoteadores } from "@/lib/followup/agent-followup-gate";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import { lerTarefa, RecusaDaAnalise, type TarefaDaAnalise } from "../analise/banco";
import { AVISO_DO_CRM } from "./saida";

interface Quem {
  admin: SupabaseClient;
  orgId: string;
}
type NaTarefa = Quem & { tarefaId: string };

/** O funil e o canal a que a pessoa limitou a tarefa. Nulo não limita. O período limita as mensagens, em `mensagensDaTarefa`. */
export interface Recorte {
  pipeline_id: string | null;
  canal_id: string | null;
}
export const SEM_LIMITE: Recorte = { pipeline_id: null, canal_id: null };

export const LIMITE_APAGADO = "limite_apagado";

/** Tarefa que perdeu o funil ou o canal do seu limite não vira tarefa da empresa inteira: é recusada. */
export function recorteDe({ pipeline_id, canal_id, limitada_a_funil, limitada_a_canal }: TarefaDaAnalise): Recorte {
  if ((limitada_a_funil && !pipeline_id) || (limitada_a_canal && !canal_id)) {
    throw new RecusaDaAnalise(LIMITE_APAGADO, "O canal ou o funil desta tarefa foi apagado, e sem ele não há o que olhar. Encerre.");
  }
  return { pipeline_id, canal_id };
}
export const recorteDaTarefa = async ({ admin, orgId, tarefaId }: NaTarefa): Promise<Recorte> =>
  recorteDe(await lerTarefa(admin, orgId, tarefaId));

const lidos = <T>({ data, error }: { data: T[]; error: { message: string } | null }): T[] => {
  if (error) throw new Error(error.message);
  return data;
};

/** Da empresa, nem pessoal nem anonimizado; no recorte, com negócio no funil e conversa no canal. */
export async function contatosAoAlcance({ admin, orgId }: Quem, ids: readonly string[], recorte: Recorte): Promise<Set<string>> {
  const linhas = lidos(
    await buscaEmLotes<{ id: string }>([...new Set(ids)], (lote) =>
      admin
        .from("contacts")
        .select("id")
        .eq("organization_id", orgId)
        .eq("is_personal", false)
        .eq("is_anonymized", false)
        .in("id", lote),
    ),
  );
  let podem = linhas.map((l) => l.id);
  const so = async (consulta: (lote: string[]) => PromiseLike<{ data: { contact_id: string }[] | null; error: { message: string } | null }>) => {
    const donos = new Set(lidos(await buscaEmLotes(podem, consulta)).map((l) => l.contact_id));
    podem = podem.filter((id) => donos.has(id));
  };
  const { pipeline_id, canal_id } = recorte;
  if (pipeline_id) {
    await so((lote) => admin.from("crm_leads").select("contact_id").eq("organization_id", orgId).eq("pipeline_id", pipeline_id).in("contact_id", lote));
  }
  if (canal_id) {
    await so((lote) =>
      admin
        .from("conversations").select("contact_id")
        .eq("organization_id", orgId).eq("channel_session_id", canal_id).eq("is_group", false).in("contact_id", lote),
    );
  }
  return new Set(podem);
}

/** Da empresa, individual, do canal e de contato ao alcance. */
export async function conversasAoAlcance(quem: Quem, ids: readonly string[], recorte: Recorte): Promise<Set<string>> {
  const todas = lidos(
    await buscaEmLotes<{ id: string; contact_id: string | null; channel_session_id: string | null }>([...new Set(ids)], (lote) =>
      quem.admin
        .from("conversations")
        .select("id, contact_id, channel_session_id")
        .eq("organization_id", quem.orgId)
        .eq("is_group", false)
        .in("id", lote),
    ),
  );
  const linhas = todas.filter((l) => !recorte.canal_id || l.channel_session_id === recorte.canal_id);
  const contatos = await contatosAoAlcance(quem, linhas.flatMap((l) => l.contact_id ?? []), { ...recorte, canal_id: null });
  return new Set(linhas.filter((l) => l.contact_id !== null && contatos.has(l.contact_id)).map((l) => l.id));
}

/** Da empresa, do funil e de contato ao alcance. Negócio sem contato não é de canal nenhum. */
export async function negociosAoAlcance(quem: Quem, ids: readonly string[], recorte: Recorte): Promise<Set<string>> {
  const todos = lidos(
    await buscaEmLotes<{ id: string; contact_id: string | null; pipeline_id: string }>([...new Set(ids)], (lote) =>
      quem.admin.from("crm_leads").select("id, contact_id, pipeline_id").eq("organization_id", quem.orgId).in("id", lote),
    ),
  );
  const linhas = todos.filter((l) => !recorte.pipeline_id || l.pipeline_id === recorte.pipeline_id);
  const contatos = await contatosAoAlcance(quem, linhas.flatMap((l) => l.contact_id ?? []), { ...recorte, pipeline_id: null });
  return new Set(linhas.filter((l) => (l.contact_id === null ? !recorte.canal_id : contatos.has(l.contact_id))).map((l) => l.id));
}

/** Linhas da empresa, entre estes ids. Id que não é desta tabela não volta. */
const citados = async <T extends { id: string }>({ admin, orgId }: Quem, tabela: string, colunas: string, ids: readonly string[]): Promise<T[]> =>
  lidos(
    await buscaEmLotes<T>(ids, (lote) =>
      admin.from(tabela).select(colunas).eq("organization_id", orgId).in("id", lote) as unknown as PromiseLike<{ data: T[] | null; error: null }>,
    ),
  );

/**
 * Agente que atende só outros canais ou só outros funis, pela versão no ar ou, em quem ainda não tem uma, pelo
 * rascunho. Os canais dele são o próprio e os dos roteadores ativos em que está. O id de uma versão também serve,
 * só pelos funis: voltar a ela ou ensaiá-la usa o canal do agente no ar.
 */
export async function agentesForaDoRecorte(quem: Quem, ids: readonly string[], recorte: Recorte): Promise<Set<string>> {
  interface Versao {
    id: string;
    agent_id: string;
    status: string;
    channel_session_id: string | null;
    pipeline_ids: string[] | null;
  }
  const colunas = "id, agent_id, status, channel_session_id, pipeline_ids";
  const unicos = [...new Set(ids)];
  const atuais = lidos(
    await buscaEmLotes<Versao>(unicos, (lote) =>
      quem.admin
        .from("ai_agent_versions").select(colunas).eq("organization_id", quem.orgId).in("agent_id", lote).in("status", ["published", "draft"]),
    ),
  );
  const noAr = new Set(atuais.filter((v) => v.status === "published").map((v) => v.agent_id));
  const { pipeline_id, canal_id } = recorte;
  const dosRoteadores = canal_id ? await numerosDosRoteadores(quem.admin, quem.orgId, atuais.map((v) => v.agent_id)) : null;
  const deOutroCanal = (v: Versao) => {
    const atende = [v.channel_session_id, ...(dosRoteadores?.get(v.agent_id) ?? [])].filter((c) => c !== null);
    return canal_id !== null && atende.length > 0 && !atende.includes(canal_id);
  };
  // Lista vazia: atende todos os funis.
  const deOutroFunil = (v: Versao) => pipeline_id !== null && !!v.pipeline_ids?.length && !v.pipeline_ids.includes(pipeline_id);
  return new Set([
    ...atuais.filter((v) => (v.status === "published" || !noAr.has(v.agent_id)) && (deOutroCanal(v) || deOutroFunil(v))).map((v) => v.agent_id),
    ...(await citados<Versao>(quem, "ai_agent_versions", colunas, unicos)).filter(deOutroFunil).map((v) => v.id),
  ]);
}

const foraDoAlcance = (frase: string) => new RecusaDaAnalise("fora_do_alcance", frase);
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const uuidsDe = (valor: unknown, semChaves?: ReadonlySet<string>): string[] => {
  const texto = JSON.stringify(valor ?? null, semChaves && ((chave, v: unknown) => (semChaves.has(chave) ? undefined : v)));
  return [...new Set((texto.match(UUID) ?? []).map((id) => id.toLowerCase()))];
};

/** O que cita outro objeto por dentro, e em quais colunas. Quem cita a sequência cita a etapa que ela confere. */
const POR_DENTRO: Readonly<Record<string, string>> = {
  followup_flow_pointers: "draft_graph, trigger_config, active_version_id",
  followup_flow_versions: "graph",
  crm_stages: "agent_id",
  calendar_event_types: "reminder_channel_session_id, reminder_meta_template_id",
  ai_agent_versions: "followup",
};
/** Nomes dos passos e das ligações do desenho: não apontam para nada fora dele. */
const DO_DESENHO = new Set(["id", "source", "target", "branch_id"]);

const DE_FORA = {
  funil: "O pedido cita outro funil ou uma etapa dele, direto ou por dentro de algo que ele usa, e esta tarefa é só de um funil. Tire o que é de outro.",
  canal: "O pedido cita outro canal, direto ou por dentro de algo que ele usa, e esta tarefa é só de um. Tire o que é de outro.",
  agente: "O pedido usa um agente que atende outro canal ou outro funil, e esta tarefa é só de um.",
} as const;

/** Dos ids pedidos, os que são de outro funil ou canal, por si ou pelo que citam por dentro, com o motivo de cada um. */
export async function foraDoRecorte(quem: Quem, pedidos: readonly string[], recorte: Recorte): Promise<Map<string, string>> {
  const { pipeline_id, canal_id } = recorte;
  if (pedidos.length === 0 || (!pipeline_id && !canal_id)) return new Map();
  const cita = new Map<string, string[]>(pedidos.map((id) => [id, []]));
  const fluxos = new Set<string>();
  for (let novos = [...cita.keys()]; novos.length > 0; ) {
    const vez = novos;
    novos = [];
    for (const [tabela, colunas] of Object.entries(POR_DENTRO)) {
      for (const { id, ...dentro } of await citados(quem, tabela, `id, ${colunas}`, vez)) {
        if (tabela === "followup_flow_pointers") fluxos.add(id);
        // Retorno desligado guarda a lista de sequências, mas a versão não usa nenhuma.
        const naoUsa = tabela === "ai_agent_versions" && (dentro as { followup: { enabled?: unknown } | null }).followup?.enabled !== true;
        const ids = naoUsa ? [] : uuidsDe(dentro, DO_DESENHO);
        cita.set(id, ids);
        for (const outro of ids) {
          if (cita.has(outro)) continue;
          cita.set(outro, []);
          novos.push(outro);
        }
      }
    }
  }

  const ids = [...cita.keys()];
  const fora = new Map<string, string>();
  if (pipeline_id) {
    for (const f of await citados(quem, "crm_pipelines", "id", ids)) if (f.id !== pipeline_id) fora.set(f.id, DE_FORA.funil);
    for (const e of await citados<{ id: string; pipeline_id: string }>(quem, "crm_stages", "id, pipeline_id", ids)) {
      if (e.pipeline_id !== pipeline_id) fora.set(e.id, DE_FORA.funil);
    }
  }
  if (canal_id) {
    for (const c of await citados(quem, "channel_sessions", "id", ids)) if (c.id !== canal_id) fora.set(c.id, DE_FORA.canal);
    // O modelo aprovado só sai pelo número dono dele.
    for (const m of await citados<{ id: string; channel_session_id: string | null }>(quem, "meta_templates", "id, channel_session_id", ids)) {
      if (m.channel_session_id && m.channel_session_id !== canal_id) fora.set(m.id, DE_FORA.canal);
    }
  }
  // Quem escreve por uma sequência é o agente que a usa. Basta um deste recorte.
  const usam = fluxos.size > 0 ? await createSupabaseFollowupGateDb(quem.admin).loadEnabledPublishedFollowupAgents(quem.orgId) : [];
  const agentes = await agentesForaDoRecorte(quem, [...ids, ...usam.map((a) => a.agentId)], recorte);
  for (const id of agentes) fora.set(id, DE_FORA.agente);
  for (const fluxo of fluxos) {
    const dele = usam.filter((a) => a.pointerIds.includes(fluxo));
    if (dele.length > 0 && dele.every((a) => agentes.has(a.agentId))) fora.set(fluxo, DE_FORA.agente);
  }

  const motivos = new Map<string, string>();
  for (const pedido of pedidos) {
    const alcanca = new Set([pedido]);
    // O conjunto cresce enquanto é percorrido: cada id traz os que ele cita.
    for (const id of alcanca) {
      const motivo = fora.get(id);
      if (motivo) {
        motivos.set(pedido, motivo);
        break;
      }
      for (const outro of cita.get(id) ?? []) alcanca.add(outro);
    }
  }
  return motivos;
}

/**
 * O recorte da tarefa, depois de recusar o pedido que sai dele. Vale para todo id citado em qualquer
 * lugar do pedido, e para o que cada um cita por dentro. Negócio que não está ao alcance (de contato pessoal
 * ou anonimizado, por exemplo) é recusado também na tarefa sem limite. `funil` é o que o pedido escolheu
 * filtrar; numa tarefa sem funil, é ele que vale. `quemSaiu: "ignora"` é para mudança já proposta: o cliente que
 * virou pessoal ou anonimizado depois não derruba o pedido, e quem mede já o deixa de fora.
 */
export async function exigirNoRecorte(
  quem: NaTarefa,
  pedido: unknown,
  { funil, quemSaiu = "recusa" }: { funil?: string; quemSaiu?: "recusa" | "ignora" } = {},
): Promise<Recorte> {
  const recorte = await recorteDaTarefa(quem);
  const { pipeline_id } = recorte;
  if (pipeline_id && funil && funil.toLowerCase() !== pipeline_id) {
    throw foraDoAlcance("Esta tarefa é só de um funil. Use o pipeline_id dela, que está em trabalho_ver, ou nenhum.");
  }
  const ids = uuidsDe(pedido);
  const [motivo] = (await foraDoRecorte(quem, ids, recorte)).values();
  if (motivo) throw foraDoAlcance(motivo);
  let negocios = (await citados(quem, "crm_leads", "id", ids)).map((n) => n.id);
  if (quemSaiu === "ignora") negocios = [...(await negociosAoAlcance(quem, negocios, SEM_LIMITE))];
  if ((await negociosAoAlcance(quem, negocios, recorte)).size < negocios.length) {
    throw foraDoAlcance("Há negócio que esta tarefa não pode usar. Use só os que vieram de trabalho_buscar_negocios.");
  }
  return { ...recorte, pipeline_id: pipeline_id ?? funil ?? null };
}

/**
 * As leituras do CRM que alcançam negócio, funil, canal ou conversa. `funil`: o campo que escolhe o funil.
 * `conta`: devolve número de negócio ou de conversa, e nenhuma sabe separar canal.
 */
const LEITURAS_COM_ALCANCE: Readonly<Record<string, { funil?: string; conta: boolean }>> = {
  crm_list_pipelines: { conta: false },
  crm_list_stages: { funil: "pipeline_id", conta: false },
  crm_get_pipeline_forecast: { funil: "pipeline_id", conta: true },
  crm_count_leads: { funil: "pipeline_id", conta: true },
  crm_get_funnel_report: { funil: "funil_id", conta: true },
  crm_count_conversations: { conta: true },
  crm_get_queue_status: { conta: true },
  crm_get_channel_status: { conta: true },
  crm_list_tags: { conta: true },
};
export const alcancaClientes = (ferramenta: string): boolean => Object.hasOwn(LEITURAS_COM_ALCANCE, ferramenta);

/** Toda leitura do CRM feita por uma execução passa por aqui: no recorte da tarefa, e marcada como dado. */
export async function lerDoCrm(
  quem: NaTarefa,
  ferramenta: string,
  args: Record<string, unknown>,
  ler: (args: Record<string, unknown>) => Promise<unknown>,
): Promise<unknown> {
  const marcar = (r: unknown) => (typeof r === "object" && r !== null && !Array.isArray(r) ? { aviso_de_dado: AVISO_DO_CRM, ...r } : r);
  const leitura = alcancaClientes(ferramenta) ? LEITURAS_COM_ALCANCE[ferramenta] : undefined;
  if (!leitura) return marcar(await ler(args));
  try {
    const campo = leitura.funil;
    const { pipeline_id, canal_id } = await exigirNoRecorte(quem, args, { funil: campo && (args[campo] as string | undefined) });
    if (leitura.conta && (canal_id || (pipeline_id && !campo))) {
      throw foraDoAlcance("Esta leitura é da empresa inteira, e a sua tarefa é só de um funil ou canal. Para um número, peça trabalho_metrica.");
    }
    const lido = await ler(campo && pipeline_id ? { ...args, [campo]: pipeline_id } : args);
    if (ferramenta !== "crm_list_pipelines" || !pipeline_id) return marcar(lido);
    return marcar({ pipelines: (lido as { pipelines: { id: string }[] }).pipelines.filter((p) => p.id === pipeline_id) });
  } catch (err) {
    if (!(err instanceof RecusaDaAnalise)) throw err;
    return { erro: err.codigo, mensagem: err.mensagem };
  }
}

/**
 * Escolhida para esta tarefa, ou ligada a ela por quem pediu, e ao alcance agora. O recorte é conferido uma vez,
 * ao escolher: o negócio que muda de funil no meio da análise não tira dela a conversa já começada.
 */
export async function conversaDaTarefa(ctx: NaTarefa, conversationId: string): Promise<boolean> {
  const selecao = await ctx.admin
    .from("trabalhadores_selecao")
    .select("conversation_id")
    .eq("organization_id", ctx.orgId)
    .eq("tarefa_id", ctx.tarefaId)
    .eq("conversation_id", conversationId)
    .neq("situacao", "fora")
    .maybeSingle();
  if (selecao.error) throw new Error(selecao.error.message);
  if (!selecao.data) {
    const vinculo = await ctx.admin
      .from("trabalhadores_vinculos")
      .select("alvo_id")
      .eq("organization_id", ctx.orgId)
      .eq("tarefa_id", ctx.tarefaId)
      .eq("tipo", "conversa")
      .eq("alvo_id", conversationId)
      .maybeSingle();
    if (vinculo.error) throw new Error(vinculo.error.message);
    if (!vinculo.data) return false;
  }
  const recorte = await recorteDaTarefa(ctx);
  return (await conversasAoAlcance(ctx, [conversationId], selecao.data ? SEM_LIMITE : recorte)).has(conversationId);
}
