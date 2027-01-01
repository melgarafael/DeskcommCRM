import { z } from "zod";

import { camposDoTipo } from "@/lib/agenda/tipos-de-agendamento";
import { canonizarTipoDeFonte } from "@/lib/ai/rag/tipos-de-fonte";
import { linhaDoRascunhoClonado, VERSION_COLUMNS, type LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";

import { ler } from "../analise/banco";
import { OPERACOES } from "../contratos";
import { operacaoDe } from "../operacoes";
import { agentesForaDoRecorte, exigirNoRecorte, foraDoRecorte, type Recorte } from "./alcance";
import { textoDoCliente } from "./saida";
import { RecusaDoServico, type AlvoDeConfiguracao, type CtxDoTrabalhador, type ServicosDoTrabalhador } from "./servicos";

type Linha = Record<string, unknown>;
type ComId = Linha & { id: string };
type Ctx = CtxDoTrabalhador;
interface Alvo {
  listar(ctx: Ctx, recorte: Recorte): Promise<Linha>;
  /** `null`: não existe nesta empresa. */
  detalhar(ctx: Ctx, id: string): Promise<Linha | null>;
}

const LISTA = 200;
const VERSOES = 20;
/** Trechos do material devolvidos por vez: dá para saber o que ele ensina sem despejar o arquivo inteiro. */
const TRECHOS = 30;

const da = ({ admin, orgId }: Ctx, tabela: string, colunas: string) =>
  admin.from(tabela).select(colunas).eq("organization_id", orgId);
const uma = (ctx: Ctx, tabela: string, colunas: string, id: string) =>
  ler<Linha | null>(tabela, da(ctx, tabela, colunas).eq("id", id).maybeSingle());

/** A lista mostra o mesmo que o pedido pode citar. */
async function soOsDoRecorte(ctx: Ctx, recorte: Recorte, linhas: ComId[]): Promise<ComId[]> {
  const fora = await foraDoRecorte(ctx, linhas.map((l) => l.id), recorte);
  return linhas.filter((l) => !fora.has(l.id));
}

const ALVOS: Record<Exclude<AlvoDeConfiguracao, "operacao">, Alvo> = {
  agente: {
    async listar(ctx, recorte) {
      const agentes = await ler<ComId[]>(
        "agentes",
        da(ctx, "ai_agents", "id, name, description, published_version_id, paused_at").is("archived_at", null).order("name").order("id").limit(LISTA),
      );
      const fora = await agentesForaDoRecorte(ctx, agentes.map((a) => a.id), recorte);
      return { agentes: agentes.filter((a) => !fora.has(a.id)) };
    },
    async detalhar(ctx, id) {
      const agente = await uma(ctx, "ai_agents", "id, name, description, published_version_id, paused_at, archived_at", id);
      if (!agente || agente.archived_at) return null;
      const versoes = await ler<Linha[]>(
        "versões",
        da(ctx, "ai_agent_versions", "id, version_number, status, published_at")
          .eq("agent_id", id).order("version_number", { ascending: false }).limit(VERSOES),
      );
      // Nunca publicado: vale o rascunho, que é o que uma proposta muda.
      const [linha] = await ler<LinhaDaVersao[]>(
        "versão do agente",
        (agente.published_version_id
          ? da(ctx, "ai_agent_versions", VERSION_COLUMNS).eq("id", agente.published_version_id as string)
          : da(ctx, "ai_agent_versions", VERSION_COLUMNS).eq("agent_id", id).eq("status", "draft").order("version_number", { ascending: false })
        ).limit(1),
      );
      // A chave do provedor não é assunto de quem prepara a mudança.
      const { credential_id: _, ...configuracao } = linha ? linhaDoRascunhoClonado(linha) : {};
      return { ...agente, versoes, configuracao: linha ? configuracao : null, configuracao_de: agente.published_version_id ? "versao_no_ar" : "rascunho" };
    },
  },
  funil: {
    async listar(ctx, { pipeline_id }) {
      const todos = da(ctx, "crm_pipelines", "id, name, description, is_default").eq("is_archived", false);
      return { funis: await ler<Linha[]>("funis", (pipeline_id ? todos.eq("id", pipeline_id) : todos).order("position").order("id").limit(LISTA)) };
    },
    async detalhar(ctx, id) {
      const funil = await uma(ctx, "crm_pipelines", "id, name, description, is_default, is_archived, updated_at", id);
      if (!funil || funil.is_archived) return null;
      const etapas = await ler<Linha[]>(
        "etapas",
        da(
          ctx, "crm_stages",
          "id, name, description, position, is_won, is_lost, win_probability, expected_duration_hours, requires_human, avisar_na_central, agent_id, updated_at",
        ).eq("pipeline_id", id).eq("is_archived", false).order("position").order("id").limit(LISTA),
      );
      return { ...funil, etapas };
    },
  },
  agenda: {
    listar: async (ctx, recorte) => ({
      tipos: await soOsDoRecorte(ctx, recorte, await ler<ComId[]>(
        "tipos de agendamento",
        da(ctx, "calendar_event_types", "id, name, category, duration_minutes, is_active").order("position").order("id").limit(LISTA),
      )),
      jornadas: await ler<Linha[]>("jornadas", da(ctx, "attendant_availability", "pessoa_id:user_id, jornada:schedule").order("user_id").limit(LISTA)),
    }),
    detalhar: (ctx, id) => uma(ctx, "calendar_event_types", ["id", "is_active", "updated_at", ...Object.keys(camposDoTipo)].join(", "), id),
  },
  retorno: {
    listar: async (ctx, recorte) => ({
      fluxos: await soOsDoRecorte(ctx, recorte, await ler<ComId[]>(
        "fluxos de retorno", da(ctx, "followup_flow_pointers", "id, name, status, surface, active_version_id").order("name").order("id").limit(LISTA),
      )),
    }),
    async detalhar(ctx, id) {
      const fluxo = await uma(
        ctx, "followup_flow_pointers", "id, name, status, surface, active_version_id, draft_graph, trigger_config, handoff_policy, updated_at", id,
      );
      if (!fluxo) return null;
      const { draft_graph, ...resto } = fluxo;
      const versoes = await ler<Linha[]>(
        "versões do fluxo",
        da(ctx, "followup_flow_versions", "id, created_at").eq("pointer_id", id).order("created_at", { ascending: false }).order("id").limit(VERSOES),
      );
      const noAr = fluxo.active_version_id ? await uma(ctx, "followup_flow_versions", "graph", fluxo.active_version_id as string) : null;
      return { ...resto, versoes, grafo: noAr?.graph ?? null, rascunho: draft_graph };
    },
  },
  memoria: {
    // A anotação pode ter nascido de uma conversa: o texto dela não manda em quem a lê aqui.
    listar: async (ctx) => ({
      anotacoes: (
        await ler<Linha[]>(
          "memória",
          da(ctx, "org_memory_entries", "id, title, source, valid_until, updated_at")
            .eq("status", "active").order("updated_at", { ascending: false }).order("id").limit(LISTA),
        )
      ).map((a) => ({ ...a, title: textoDoCliente(a.title as string) })),
    }),
    async detalhar(ctx, id) {
      const a = await uma(ctx, "org_memory_entries", "id, title, body, source, status, valid_until, updated_at", id);
      return a && { ...a, title: textoDoCliente(a.title as string), body: textoDoCliente(a.body as string) };
    },
  },
  conhecimento: {
    listar: async (ctx) => ({
      materiais: (
        await ler<Linha[]>(
          "conhecimento", da(ctx, "ai_knowledge_sources", "id, name, source_type, status, chunks_count").eq("is_active", true).order("name").order("id").limit(LISTA),
        )
      ).map((m) => ({ ...m, name: textoDoCliente(m.name as string) })),
    }),
    async detalhar(ctx, id) {
      const material = await uma(
        ctx, "ai_knowledge_sources", "id, name, source_type, status, chunks_count, is_active, active_kb_version_id, updated_at", id,
      );
      if (!material?.is_active) return null;
      // O material feito de conversas é fala de cliente: conversa só se lê em trabalho_ler_conversa.
      const deConversas = canonizarTipoDeFonte(material.source_type as string) === "conversas";
      const trechos = material.active_kb_version_id && !deConversas
        ? await ler<Linha[]>(
            "trechos",
            da(ctx, "ai_chunks", "content")
              .eq("knowledge_source_id", id).eq("kb_version_id", material.active_kb_version_id as string).order("position").limit(TRECHOS),
          )
        : [];
      return { ...material, name: textoDoCliente(material.name as string), trechos: trechos.map((t) => textoDoCliente(t.content as string)) };
    },
  },
};

function operacoes({ funcoes }: Ctx, escolhida: string | undefined): Linha {
  const permitidas = OPERACOES.map((chave) => operacaoDe(chave)!).filter((o) => o.funcoes.some((f) => funcoes.includes(f)));
  if (!escolhida) return { operacoes: permitidas.map(({ chave, rotulo }) => ({ operacao: chave, rotulo })) };
  const operacao = permitidas.find((o) => o.chave === escolhida);
  if (!operacao) throw new RecusaDoServico("operacao_fora_da_funcao", "Este tipo de mudança não é da sua função.");
  return {
    operacao: operacao.chave,
    rotulo: operacao.rotulo,
    formato: z.toJSONSchema(operacao.conteudo, { io: "input", unrepresentable: "any" }),
  };
}

export const verConfiguracao: ServicosDoTrabalhador["verConfiguracao"] = async (ctx, { alvo, id, operacao }) => {
  if (alvo === "operacao") return operacoes(ctx, operacao);
  const recorte = await exigirNoRecorte(ctx, id);
  if (!id) return ALVOS[alvo].listar(ctx, recorte);
  const detalhe = await ALVOS[alvo].detalhar(ctx, id);
  if (!detalhe) throw new RecusaDoServico("configuracao_inexistente", "Este id não existe nesta empresa. Chame sem id para ver a lista.");
  return detalhe;
};
