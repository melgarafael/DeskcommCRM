import "server-only";
import { consultarDestino } from "./captacao-do-operador";
import { randomUUID } from "node:crypto";
import { recebimentosDaEntrada } from "@/lib/operacao/entradas-automaticas";
import { listarRegrasAutomaticas, execucoesDasRegras } from "@/lib/operacao/regras-automaticas";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import {
  buscarConhecimento,
  LIMIAR_PADRAO_BUSCA,
  resolverAcervoDoAgente,
} from "@/lib/ai/knowledge/busca";
import { criaRetornoDbSupabase } from "@/lib/followup/retorno-crm";
import { createAdminClient } from "@/lib/supabase/admin";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import {
  exigirRegistro as exigir,
  lerAlvo,
  negado,
  type RegistrosConsultados,
} from "./leitura-do-registro";
import { consultarAtendimento, type ConsultasDeAtendimento } from "./atendimento-revisado";
import { chaveDoPasso } from "../assinatura-do-plano";
import type { ConsultaOperacao, PassoOperacao } from "./operacao-ia-schema";
type Fluxo = Extract<PassoOperacao["efeito"], { acao: "iniciar_fluxo" }>["fluxo"];
export function fontesOperacao(registros: RegistrosConsultados) {
  return {
    registros,
    atendimento: new Map() as ConsultasDeAtendimento,
    entradas: new Map<string, { id: string; versao: string }>(),
    regras: new Map<string, string>(),
    fluxos: new Map<string, Fluxo>(),
    retornos: new Map<string, { id: string; contato: string; assinatura: string }>(),
  };
}
export type FontesOperacao = ReturnType<typeof fontesOperacao>;
export const telaOperacao = {
  respostas_rapidas: "/app/templates",
  avisos_do_aparelho: "/app/connections",
  canais: "/app/connections",
  entradas: "/app/webhooks",
  destino_entrada: "/app/webhooks",
  recebimentos: "/app/webhooks",
  regras: "/app/webhooks",
  execucoes: "/app/webhooks",
  melhorias: "/app/ai/evolution",
  materiais: "/app/ai/knowledge/sources",
  conhecimento: "/app/ai/knowledge/sources",
  retornos: "/app/ai/followups",
  fluxos: "/app/ai/followups",
} as const;
function guardar<T>(mapa: Map<string, T>, valor: T) {
  const chave = randomUUID();
  mapa.set(chave, valor);
  return chave;
}
export async function alvoConsultado(
  c: ContextoPlano,
  f: FontesOperacao,
  referencia: string,
  origem: "negocio" | "contato",
) {
  const anterior = f.registros.get(referencia);
  exigir(
    anterior?.origem === origem,
    "Consulte o contato ou negócio pelo nome antes de continuar.",
  );
  const { alvo } = await lerAlvo(c, origem, anterior.id);
  exigir(alvo.assinatura === anterior.assinatura);
  return alvo;
}
export async function consultarOperacao(
  c: ContextoPlano,
  q: ConsultaOperacao,
  telas: readonly string[],
  f: FontesOperacao,
) {
  exigir(telas.includes(telaOperacao[q.fonte]), negado);
  const deps = {
    organizationId: c.org,
    supabase: c.db,
    actor: { type: "user" as const, id: c.usuario },
    requestId: c.requestId,
  };
  switch (q.fonte) {
    case "respostas_rapidas":
    case "avisos_do_aparelho":
      return consultarAtendimento(c, q, f.atendimento);
    case "canais": {
      await acesso(c, "channel_sessions");
      const base = () =>
        c.db
          .from("channel_sessions")
          .select("display_name,status,last_status_change_at,last_health_check_at")
          .eq("organization_id", c.org)
          .in("provider", [...PROVIDERS_DE_MENSAGEM]);
      const r = await queryTolerantToMissingArchived(
        () => base().is(ARCHIVED_AT, null).order("created_at").limit(41),
        () => base().order("created_at").limit(41),
      );
      exigir(!r.error && r.data, "Não consegui conferir as conexões.");
      return {
        canais: r.data.slice(0, 40),
        parcial: r.data.length > 40,
        pode_incluir_arquivados: r.schemaOutdated,
      };
    }
    case "destino_entrada":
      exigir(telas.includes("/app/kanban"), negado);
      return consultarDestino(c, q.nome, (x) => guardar(f.entradas, x));
    case "entradas": {
      await acesso(c, "webhook_sources");
      // A listagem administrativa também lê colunas cifradas. Esta consulta usa
      // a sessão do gestor e só precisa dos campos públicos do diagnóstico.
      const { data: lista } = await c.db
        .from("webhook_sources")
        .select("id,name,is_active,kind,authorize_ai_on_capture,updated_at")
        .eq("organization_id", c.org)
        .order("created_at", { ascending: false })
        .limit(41)
        .throwOnError();
      return {
        parcial: lista.length > 40,
        entradas: lista.slice(0, 40).map((x) => ({
          entrada: guardar(f.entradas, { id: x.id, versao: x.updated_at }),
          nome: x.name,
          ativa: x.is_active,
          tipo: x.kind,
          autoriza_ia: x.authorize_ai_on_capture,
        })),
      };
    }
    case "recebimentos": {
      await acesso(c, "webhook_sources");
      const id = f.entradas.get(q.entrada)?.id;
      exigir(id, "Liste as entradas desta empresa primeiro.");
      const lista = await recebimentosDaEntrada(deps, { id, limite: 21 });
      return {
        parcial: lista.length > 20,
        recebimentos: lista.slice(0, 20).map((x) => ({
          em: x.recebido_em,
          assinatura_valida: x.assinatura_valida,
          situacao: x.status,
          campos: x.campos_recebidos.filter((k) => /^[\w.-]{1,64}$/.test(k)).slice(0, 40),
        })),
      };
    }
    case "regras": {
      await acesso(c, "automation_rules");
      const lista = await listarRegrasAutomaticas(deps);
      return {
        parcial: lista.length > 40,
        regras: lista.slice(0, 40).map((x) => ({
          regra: guardar(f.regras, x.id),
          nome: x.name,
          ativa: x.is_active,
          gatilho: x.trigger_event,
          condicoes: x.quantidade_de_condicoes,
          acoes: x.acoes,
          ultima: x.last_run_at,
          execucoes: x.run_count,
        })),
      };
    }
    case "execucoes": {
      await acesso(c, "automation_rules");
      await acesso(c, "automation_rule_runs");
      const ruleId = q.regra ? f.regras.get(q.regra) : undefined;
      exigir(!q.regra || ruleId, "Liste as regras antes de escolher uma.");
      const lista = await execucoesDasRegras(deps, {
        ruleId,
        apenasFalhas: q.so_falhas,
        limite: 21,
      });
      // Textos de erro livres podem conter URLs autenticadas e dados de clientes.
      return {
        parcial: lista.length > 20,
        execucoes: lista.slice(0, 20).map((x) => ({
          regra: x.regra,
          situacao: x.status,
          em: x.quando,
          acoes_com_falha: x.falhas.map((a) => a.acao),
        })),
      };
    }
    case "melhorias": {
      await acesso(c, "ai_evolution");
      const { data } = await createAdminClient()
        .from("flywheel_distiller_proposals")
        .select("type,dataset,target,content,proposed_at,applied_at")
        .eq("organization_id", c.org)
        .order("proposed_at", { ascending: false })
        .limit(21)
        .throwOnError();
      return {
        parcial: data.length > 20,
        sugestoes: data.slice(0, 20).map((x) => ({
          em: x.proposed_at,
          aplicada_em: x.applied_at,
          tipo: x.type,
          grupo: x.dataset,
          alvo: typeof x.target === "string" ? x.target.slice(0, 140) : null,
          sugestao: typeof x.content === "string" ? x.content.slice(0, 500) : null,
        })),
      };
    }
    case "materiais": {
      await acesso(c, "ai_knowledge");
      const { data } = await c.db
        .from("ai_knowledge_sources")
        .select("name,source_type,status,last_index_status,last_indexed_at,chunks_count,is_active")
        .eq("organization_id", c.org)
        .order("created_at", { ascending: false })
        .limit(41)
        .throwOnError();
      return { parcial: data.length > 40, materiais: data.slice(0, 40) };
    }
    case "conhecimento": {
      exigir(telas.includes("/app/ai/agents"), negado);
      await acesso(c, "ai_knowledge");
      await acesso(c, "ai_agents");
      const { data } = await c.db
        .from("ai_agents")
        .select("id,config")
        .eq("organization_id", c.org)
        .ilike("name", termo(q.agente))
        .limit(2)
        .throwOnError();
      const agente = unico(data, "Identifique um único agente pelo nome.");
      const ids = await resolverAcervoDoAgente(c.db, c.org, agente.id);
      if (!ids.length) return { trechos: [], aviso: "Sem material publicado para este agente." };
      const fontes = await c.db
        .from("ai_knowledge_sources")
        .select("id,name")
        .eq("organization_id", c.org)
        .eq("is_active", true)
        .in("id", ids)
        .throwOnError();
      const nomes = new Map(fontes.data.map((x) => [x.id, x.name]));
      if (!nomes.size)
        return { trechos: [], aviso: "Sem material ativo disponível para este agente." };
      // Mesmo limite de similaridade da busca do operador no acervo do agente.
      const limite = (agente.config as { rag_similarity_threshold?: unknown } | null)
        ?.rag_similarity_threshold;
      const r = await buscarConhecimento(createAdminClient(), {
        organizationId: c.org,
        knowledgeSourceIds: [...nomes.keys()],
        pergunta: q.pergunta,
        topK: 5,
        limiar:
          typeof limite === "number" && limite >= 0 && limite <= 1 ? limite : LIMIAR_PADRAO_BUSCA,
      }).catch((erro: unknown) => {
        // Falha do provedor não é uma busca vazia. Nunca propague a resposta
        // bruta, que pode conter informações da credencial ou do material.
        if (erro instanceof Error && erro.name === "AI_APICallError" && "statusCode" in erro) {
          if (erro.statusCode === 401 || erro.statusCode === 403)
            throw new Impedimento(
              "O provedor recusou a autorização para buscar nos materiais. Peça ao administrador da empresa que confira a credencial da busca em IA › Credenciais. A conversa usa uma configuração separada.",
            );
        }
        throw erro;
      });
      return {
        trechos: r.trechos.flatMap((x) =>
          x.knowledge_source_id && nomes.has(x.knowledge_source_id)
            ? [
                {
                  fonte: nomes.get(x.knowledge_source_id),
                  texto: x.content.slice(0, 650),
                  similaridade: x.similarity,
                },
              ]
            : [],
        ),
      };
    }
    case "fluxos": {
      await acesso(c, "followup_flows");
      const { data } = await c.db
        .from("followup_flow_pointers")
        .select("id,name,active_version_id")
        .eq("organization_id", c.org)
        .eq("surface", "followup")
        .eq("status", "active")
        .order("name")
        .limit(41)
        .throwOnError();
      return {
        parcial: data.length > 40,
        fluxos: data.slice(0, 40).flatMap((x) =>
          x.active_version_id
            ? [
                {
                  fluxo: guardar(f.fluxos, {
                    id: x.id,
                    nome: x.name,
                    versao: x.active_version_id,
                  }),
                  nome: x.name,
                },
              ]
            : [],
        ),
      };
    }
    case "retornos": {
      exigir(telas.includes("/app/contacts"), negado);
      await acesso(c, "followup_flows");
      const alvo = await alvoConsultado(c, f, q.contato, "contato");
      const lista = await criaRetornoDbSupabase(createAdminClient()).lista(c.org, alvo.id, 21);
      return {
        pessoa: alvo.pessoa,
        parcial: lista.length > 20,
        retornos: lista.slice(0, 20).map((x) => ({
          retorno:
            x.situacao === "agendado"
              ? guardar(f.retornos, {
                  contato: alvo.id,
                  id: x.id,
                  assinatura: chaveDoPasso(c.org, "retorno", x),
                })
              : null,
          situacao: x.situacao,
          quando: x.quando,
          prometido_para: x.prometidoPara,
          motivo: x.motivo.slice(0, 200),
        })),
      };
    }
  }
}
