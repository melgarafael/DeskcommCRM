import "server-only";
import { z } from "zod";
import {
  conditionsSchema,
  evaluateConditions,
  type ConditionNode,
} from "@/lib/automation/conditions";
import { actionSchema } from "@/lib/schemas/webhooks";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
import { ensaiarPrimeiraMensagem } from "./ensaio-da-primeira-mensagem";
import { lerRecorteDeEtapa, lerTarefaDaEtapa } from "../ativacao-com-tarefa";
import { ensaiarFluxo } from "./ensaio-do-fluxo";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";

export const pedidoDeEnsaioDaRegra = z.strictObject({
  regra: z.string().trim().min(1).max(120).nullable(),
  evento: z.string().trim().min(1).max(100).nullable(),
});
const identificar = "Informe o nome exato da automação ou abra o editor dela.";
const acoesGravadas = z.array(z.object({ type: z.string(), config: z.unknown() })).max(10);
// O editor grava os valores desligados mesmo quando o negócio não tem recorte.
const gatilhoSemRecorte = z.strictObject({
  webhook_source_id: z.null().optional(),
  uma_vez_por_contato: z.literal(false).optional(),
});
const eventosDeNegocio = new Set(["lead.created", "lead.won", "lead.lost"]);

function etiquetas(no: ConditionNode): string[] | null {
  if ("field" in no) return no.field === "contact.tags" && no.op === "contains" ? [no.value] : null;
  const lista: string[] = [];
  for (const filho of no.all ?? no.any ?? []) {
    const tags = etiquetas(filho);
    if (!tags) return null;
    lista.push(...tags);
  }
  return lista;
}

/** Os dois contatos e seus eventos existem apenas como entrada para o avaliador do CRM. */
function ensaiarFiltro(conditions: unknown, evento: string) {
  const filtro = conditionsSchema.safeParse(conditions ?? []);
  if (!filtro.success) return null;
  const tags = etiquetas(Array.isArray(filtro.data) ? { all: filtro.data } : filtro.data);
  if (!tags) return null;
  return [[...new Set(tags)], []].map((tags, i) => ({
    contato: i === 0 ? "exemplo" : "controle",
    etiquetas: tags,
    passa_no_filtro: evaluateConditions(filtro.data, {
      event: { id: "ensaio-" + i, event_type: evento },
      contact: { id: "ficticio-" + i, tags },
    }),
  }));
}

function ensaiarEtapa({
  funil,
  etapa,
  entrada,
  filtros,
}: NonNullable<Awaited<ReturnType<typeof lerRecorteDeEtapa>>>) {
  const tags = entrada ? [entrada] : [];
  const passa = (pipeline_id: string, to_stage_id: string, etiquetas: string[]) =>
    evaluateConditions(filtros, {
      lead: { pipeline_id },
      event: { to_stage_id },
      contact: { tags: etiquetas },
    });
  return {
    funil: funil.name,
    etapa: etapa.name,
    passa_na_etapa: passa(funil.id, etapa.id, tags),
    passa_em_outra_etapa: passa(funil.id, "outra-etapa", tags),
    passa_em_outro_funil: passa("outro-funil", etapa.id, tags),
    ...(entrada && {
      etiqueta_exigida: entrada,
      passa_sem_etiqueta: passa(funil.id, etapa.id, []),
    }),
  };
}

function percurso(acoes: unknown) {
  const lidas = acoesGravadas.safeParse(acoes);
  if (!lidas.success) return { estado: "acoes_invalidas" } as const;
  const anteriores: string[] = [];
  for (const a of lidas.data) {
    if (a.type !== "add_tag" && a.type !== "create_task" && a.type !== "start_message_flow")
      return { estado: "acao_fora_do_ensaio", anteriores } as const;
    const nativa = actionSchema.safeParse(a);
    if (!nativa.success) return { estado: "acoes_invalidas", anteriores } as const;
    if (nativa.data.type === "start_message_flow") {
      if (nativa.data.config.surface === "atendimento")
        return { estado: "inicia_roteiro_de_atendimento", anteriores } as const;
      return {
        estado: "iniciar_followup",
        anteriores,
        id: nativa.data.config.flow_pointer_id,
        substitui_inscricao: nativa.data.config.replace_live_flow === true,
      } as const;
    }
    anteriores.push(a.type);
  }
  return { estado: "sem_acao_de_iniciar_followup", anteriores } as const;
}

function preverPrimeiraEtapa(valor: unknown) {
  const g = flowGraphSchema.safeParse(valor);
  if (!g.success || !validateFlowForPublish(g.data).ok)
    return { estado: "desenho_invalido" } as const;
  if (g.data.nodes.some((n) => n.type === "wait" && n.config.mode === "smart"))
    return { estado: "depende_do_planejamento_de_tempo" } as const;
  const prova = ensaiarFluxo(g.data);
  const primeira = prova.passos[1];
  if (!primeira) return { estado: prova.estado };
  return {
    estado: "etapa_alcancada_no_ensaio",
    etapa: primeira,
    minutos_ate_proxima_etapa: primeira.tipo === "wait" ? (prova.passos[2]?.minuto ?? null) : null,
  };
}

export async function ensaiarRegra(
  c: ContextoPlano,
  caminho: string,
  pedido: z.infer<typeof pedidoDeEnsaioDaRegra>,
) {
  await acesso(c, "automation_rules");
  const editor = z.uuid().safeParse(/^\/app\/webhooks\/automacoes\/([^/]+)\/?$/.exec(caminho)?.[1]);
  const busca = c.db
    .from("automation_rules")
    .select("id,name,is_active,trigger_event,trigger_config,conditions,actions")
    .eq("organization_id", c.org);
  if (!pedido.regra && !editor.success) throw new Impedimento(identificar);
  const consulta = pedido.regra ? busca.eq("name", pedido.regra) : busca.eq("id", editor.data!);
  const { data } = await consulta.limit(2).throwOnError();
  if (data.length !== 1) throw new Impedimento(identificar);
  const r = data[0]!;
  const referencias = [{ nome: r.name, href: "/app/webhooks/automacoes/" + r.id }];
  const base = {
    regra: r.name,
    ativa: r.is_active,
    evento_da_regra: r.trigger_event,
    evento_ensaiado: pedido.evento ?? r.trigger_event,
  };
  if (base.evento_ensaiado !== r.trigger_event)
    return { referencias, leitura: { ...base, estado: "evento_nao_dispara_a_regra" } };
  const tarefa = await lerTarefaDaEtapa(c, r);
  if (tarefa) {
    const alvo = tarefa.tarefa;
    return {
      referencias,
      leitura: {
        ...base,
        estado: "ensaio_de_tarefa_por_etapa",
        ...ensaiarEtapa({ ...alvo, entrada: tarefa.entrada, filtros: tarefa.filtros }),
        tarefa: alvo.titulo,
        prazo_em_dias: alvo.vence_em_dias,
        hoje: r.is_active ? "habilitada" : "regra_pausada",
        destinatario: "dono_do_negocio",
        sem_dono: "acao_pulada",
        tarefa_criada_no_ensaio: false,
      },
    };
  }
  if (r.trigger_event === "lead.created") {
    const { lerRegraDeCaptacao, ensaiarCaptacao } = await import("./tarefa-da-entrada");
    const captacao = await lerRegraDeCaptacao(c, r);
    if (captacao)
      return {
        referencias,
        leitura: {
          ...base,
          estado: "ensaio_de_tarefa_por_entrada",
          entrada: captacao.entrada.nome,
          entrada_ativa: captacao.entrada.ativa,
          funil: captacao.funil.name,
          etiqueta: captacao.etiqueta,
          tarefa: captacao.titulo,
          prazo_em_dias: captacao.vence_em_dias,
          destinatario: captacao.responsavel?.nome ?? "dono_do_negocio",
          casos: ensaiarCaptacao(r),
          tarefa_criada_no_ensaio: false,
        },
      };
  }
  const primeira = await ensaiarPrimeiraMensagem(c, r);
  if (primeira) return { referencias, leitura: { ...base, ...primeira } };

  const acao = percurso(r.actions);
  const porEtapa =
    r.trigger_event === "lead.stage_changed" &&
    acao.estado === "iniciar_followup" &&
    !acao.anteriores.length
      ? await lerRecorteDeEtapa(c, r)
      : null;
  if (
    !porEtapa &&
    (!eventosDeNegocio.has(r.trigger_event) ||
      !gatilhoSemRecorte.safeParse(r.trigger_config ?? {}).success)
  )
    return { referencias, leitura: { ...base, estado: "gatilho_requer_contexto_adicional" } };
  const casos = porEtapa ? ensaiarEtapa(porEtapa) : ensaiarFiltro(r.conditions, r.trigger_event);
  if (!casos) return { referencias, leitura: { ...base, estado: "filtro_requer_outros_dados" } };
  if (acao.estado !== "iniciar_followup")
    return {
      referencias,
      leitura: { ...base, casos, percurso: acao, estado: "ensaio_ate_as_acoes" },
    };
  await acesso(c, "followup_flows");
  const { data: f } = await c.db
    .from("followup_flow_pointers")
    .select("id,name,status,active_version_id,draft_graph")
    .eq("organization_id", c.org)
    .eq("surface", "followup")
    .eq("id", acao.id)
    .maybeSingle()
    .throwOnError();
  const trecho = {
    ...base,
    casos,
    acoes_antes_do_followup: acao.anteriores,
    substitui_inscricao: acao.substitui_inscricao,
  };
  if (!f) return { referencias, leitura: { ...trecho, estado: "followup_da_acao_indisponivel" } };
  referencias.push({ nome: f.name, href: "/app/ai/followups/" + f.id });
  const versao = f.active_version_id
    ? await c.db
        .from("followup_flow_versions")
        .select("graph")
        .eq("organization_id", c.org)
        .eq("pointer_id", f.id)
        .eq("id", f.active_version_id)
        .maybeSingle()
        .throwOnError()
    : null;
  const grafo = f.active_version_id ? versao?.data?.graph : f.draft_graph;
  return {
    referencias,
    leitura: {
      ...trecho,
      estado: "ensaio_da_configuracao",
      followup: f.name,
      situacao_do_fluxo: f.status,
      origem_do_desenho: f.active_version_id ? "versao_publicada" : "rascunho",
      hoje: !r.is_active
        ? "regra_pausada"
        : f.status !== "active" || !f.active_version_id
          ? "fluxo_inativo"
          : !grafo
            ? "versao_indisponivel"
            : "tentaria_inscricao_para_quem_passar",
      se_as_acoes_anteriores_e_a_inscricao_derem_certo: preverPrimeiraEtapa(grafo),
    },
  };
}
