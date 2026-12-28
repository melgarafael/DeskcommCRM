import "server-only";
import { resolverTarefaDaEntrada, ensaiarCaptacao } from "./tarefa-da-entrada";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { evaluateConditions } from "@/lib/automation/conditions";
import { actionSchema, createAutomationRuleSchema } from "@/lib/schemas/webhooks";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
import { prepararFluxoExistente } from "./espera-do-fluxo";
import { resolverCanalDeSaida } from "./canal-de-saida";
import { resolverRecorte } from "./funil-da-rotina";
import { montarRevisao } from "./plano";
import { chaveDoPasso } from "../assinatura-do-plano";
import { acesso, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import {
  pedidoDeRotina,
  type PedidoDeRotina,
  type Passo,
  type Rascunho,
  type ReciboDoPasso,
  type Rotina,
} from "./plano";

const duplicado =
  "Já existe um recurso com esse nome. Revise o existente no editor ou escolha outro nome.";
const semFluxo = "Inclua o follow-up no plano com o mesmo nome usado no vínculo.";
const invalido = "Não consegui validar a rotina. Revise o pedido antes de salvar.";
function exigir(ok: unknown, erro = mudou): asserts ok {
  if (!ok) throw new Impedimento(erro);
}
function igual(a: unknown, b: unknown) {
  exigir(hashDoCorpo(a) === hashDoCorpo(b));
}
function nome(v: string) {
  return v.normalize("NFKC").trim().toLowerCase();
}
const tabelas = {
  agente: "ai_agents",
  fluxo: "followup_flow_pointers",
  automacao: "automation_rules",
} as const;
async function autorizar(c: ContextoPlano, t: Rotina["recurso"]) {
  if (t !== "agente") return acesso(c, t === "fluxo" ? "followup_flows" : "automation_rules");
  const a = await requireRole("admin", { requestId: c.requestId, resource: "ai_agents" });
  exigir(
    a.ok && a.org.orgId === c.org && a.user.id === c.usuario,
    "Sem permissão para esta operação.",
  );
}

export function desenharFluxo(r: Extract<Rotina, { recurso: "fluxo" }>) {
  const nodes: {
    id: string;
    type: string;
    label: string;
    position: { x: number; y: number };
    config: unknown;
  }[] = [];
  function no(type: string, label: string, config: unknown) {
    nodes.push({
      id: "n" + nodes.length,
      type,
      label,
      position: { x: nodes.length * 300, y: 0 },
      config,
    });
  }
  no("trigger", "▶", {});
  for (const e of r.etapas) {
    no("wait", e.espera_minutos + " min", { mode: "fixed", duration_ms: e.espera_minutos * 60000 });
    const label = e.texto.slice(0, 48);
    if (e.acao === "lembrete")
      no("internal_task", label, {
        titulo: e.texto,
        atribuir_a: "dono_do_lead",
        prioridade: "medium",
        vence_em_dias: e.vence_em_dias,
      });
    else no("action", label, { mode: "text", body: e.texto });
  }
  no("end", "■", { outcome: "exhausted" });
  const graph = flowGraphSchema.parse({
    nodes,
    edges: nodes.slice(1).map((n, i) => ({
      id: "e" + i,
      source: nodes[i]!.id,
      target: n.id,
      condition: { type: "always" },
    })),
    settings: { somente_interno: r.etapas.every((e) => e.acao === "lembrete") },
  });
  exigir(validateFlowForPublish(graph).ok, invalido);
  return graph;
}
function acaoDaRotina(
  r: Extract<Rotina, { recurso: "automacao" }>,
  fluxo: string | null,
  canal?: Rascunho["canal_saida"],
  captacao?: Rascunho["captacao"],
) {
  const efeito = r.efeito;
  switch (efeito.acao) {
    case "primeira_mensagem":
      exigir(canal, invalido);
      return {
        type: "send_whatsapp_message",
        config: {
          channel_session_id: canal.id,
          template: efeito.texto,
          ...(canal.primeiro_contato && {
            primeiro_contato: { publico: r.etiqueta, autorizacao: efeito.autorizacao },
          }),
          quando_ha_compromisso: "nao_enviar",
        },
      };
    case "etiquetar":
      return { type: "add_tag", config: { destino: "contato", tags: [efeito.etiqueta] } };
    case "tarefa_de_entrada":
    case "tarefa":
      return {
        type: "create_task",
        config: {
          titulo: efeito.titulo,
          vence_em_dias: efeito.vence_em_dias,
          prioridade: "medium",
          atribuir_a: captacao?.responsavel
            ? { usuario_id: captacao.responsavel.id }
            : "dono_do_lead",
        },
      };
    case "iniciar":
      return {
        type: "start_message_flow",
        config: { flow_pointer_id: fluxo, surface: "followup", replace_live_flow: false },
      };
  }
}

export function montarRegra(
  r: Extract<Rotina, { recurso: "automacao" }>,
  fluxo: string | null,
  destino?: Rascunho["destino"],
  canal?: Rascunho["canal_saida"],
  captacao?: Rascunho["captacao"],
) {
  exigir((r.efeito.acao === "tarefa_de_entrada") === Boolean(captacao), invalido);
  if (r.efeito.acao === "tarefa_de_entrada") {
    exigir(
      captacao &&
        destino &&
        !destino.etapa &&
        r.evento === "lead.created" &&
        nome(r.efeito.entrada) === nome(captacao.entrada.nome),
      invalido,
    );
    exigir(nome(r.efeito.responsavel ?? "") === nome(captacao.responsavel?.nome ?? ""), invalido);
  }
  exigir(Boolean(r.recorte) === Boolean(destino), invalido);
  exigir(r.etiqueta || destino, invalido);
  exigir((r.evento === "lead.stage_changed") === Boolean(destino?.etapa), invalido);
  const primeira = r.efeito.acao === "primeira_mensagem" ? r.efeito : null;
  const eventoDoContato = r.evento === "contact.phone_added" || r.evento === "contact.tag_added";
  if (eventoDoContato) exigir(r.etiqueta && !destino && r.efeito.acao !== "tarefa", invalido);

  if (primeira) {
    exigir(
      eventoDoContato && r.etiqueta && canal && nome(canal.nome) === nome(primeira.canal),
      invalido,
    );
    exigir(
      !evaluateConditions(
        [{ field: "contact.tags", op: "contains", value: primeira.autorizacao }],
        { contact: { tags: [r.etiqueta] } },
      ),
      "Use etiquetas distintas para o público de origem e para a autorização do contato.",
    );
  }
  if (r.efeito.acao === "etiquetar" && r.etiqueta)
    exigir(nome(r.etiqueta) !== nome(r.efeito.etiqueta), invalido);
  const acao = acaoDaRotina(r, fluxo, canal, captacao);
  // Uma instalação que ignore a autorização de primeiro contato não pode salvar essa ação.
  if (primeira) {
    const nativa = actionSchema.safeParse(acao);
    if (
      !canal?.primeiro_contato ||
      !nativa.success ||
      nativa.data.type !== "send_whatsapp_message" ||
      !("primeiro_contato" in nativa.data.config) ||
      !nativa.data.config.primeiro_contato
    )
      throw new Impedimento(
        "Este motor não oferece a proteção para primeiro contato. Nenhuma mensagem foi preparada.",
      );
  }
  return createAutomationRuleSchema.parse({
    name: r.nome,
    trigger_event: r.evento,
    trigger_config: captacao
      ? { webhook_source_id: captacao.entrada.id }
      : primeira
        ? { uma_vez_por_contato: true }
        : {},
    conditions: [
      ...(primeira
        ? [
            { field: "contact.tags", op: "contains", value: primeira.autorizacao },
            { field: "contact.phone_number", op: "is_not_empty", value: "" },
          ]
        : []),
      ...(r.evento === "contact.tag_added"
        ? [
            {
              field: "event.added_tags",
              op: "contains",
              value: primeira?.autorizacao ?? r.etiqueta,
            },
          ]
        : []),
      ...(r.etiqueta ? [{ field: "contact.tags", op: "contains", value: r.etiqueta }] : []),
      ...(destino ? [{ field: "lead.pipeline_id", op: "eq", value: destino.funil.id }] : []),
      ...(destino?.etapa
        ? [{ field: "event.to_stage_id", op: "eq", value: destino.etapa.id }]
        : []),
    ],
    actions: [acao],
  });
}

export function ordenarRotina(
  org: string,
  pedido: PedidoDeRotina,
  existentes = new Map<string, string>(),
): Rascunho[] {
  const lista = pedidoDeRotina.parse(pedido).recursos;
  const id = (r: Rotina) => chaveDoPasso(org, "rascunho:" + r.recurso, nome(r.nome));
  exigir(new Set(lista.map(id)).size === lista.length, "Há passos repetidos. Revise o pedido.");
  const fluxos = lista.filter((r) => r.recurso === "fluxo");
  // O modelo aponta por nome. Só o servidor resolve o vínculo e a ordem de criação.
  return [...fluxos, ...lista.filter((r) => r.recurso !== "fluxo")].map((r) => {
    const alvo =
      r.recurso === "agente"
        ? r.fluxo
        : r.recurso === "automacao" && r.efeito.acao === "iniciar"
          ? r.efeito.fluxo
          : null;
    const fluxo = fluxos.find((f) => f.nome === alvo);
    const fluxo_id = fluxo ? id(fluxo) : alvo ? (existentes.get(alvo) ?? null) : null;
    exigir(!alvo || fluxo_id, semFluxo);
    if (r.recurso === "fluxo") desenharFluxo(r);
    if (r.recurso === "automacao" && !r.recorte && r.efeito.acao !== "primeira_mensagem")
      montarRegra(r, fluxo_id);
    return { tipo: "rascunho", conteudo: r, versao: null, id: id(r), fluxo_id };
  });
}

async function conferirSaida(c: ContextoPlano, p: Rascunho) {
  const r = p.conteudo;
  if (p.captacao || (r.recurso === "automacao" && r.efeito.acao === "tarefa_de_entrada"))
    igual(await resolverTarefaDaEntrada(c, p), p.captacao);
  if (r.recurso === "automacao" && r.efeito.acao === "primeira_mensagem") {
    const canal = await resolverCanalDeSaida(c, r.efeito.canal);
    exigir(p.canal_saida, invalido);
    igual(canal, { id: p.canal_saida.id, nome: p.canal_saida.nome });
  }
}

async function existe(c: ContextoPlano, p: Rascunho) {
  const r = p.conteudo;
  await autorizar(c, r.recurso);
  exigir(!r.nome.includes("*"), "Informe o nome sem asteriscos.");
  const { data } = await c.db
    .from(tabelas[r.recurso])
    .select("id")
    .eq("organization_id", c.org)
    .ilike(
      "name",
      r.nome.replace(/[\\%_]/g, (m) => "\\" + m),
    )
    .limit(2)
    .throwOnError();
  exigir(!data.length || (data.length === 1 && data[0]?.id === p.id), duplicado);
  return data.length === 1;
}

export async function verificarRascunho(c: ContextoPlano, p: Rascunho): Promise<ReciboDoPasso> {
  const r = p.conteudo;
  await autorizar(c, r.recurso);
  let versao: string;
  if (r.recurso === "agente") {
    const { data } = await c.db
      .from("ai_agents")
      .select(
        "name,kind,model,is_default,archived_at,paused_at,published_version_id,updated_at,system_prompt",
      )
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .single()
      .throwOnError();
    exigir(
      data.name === r.nome &&
        data.kind === "mcp_agent" &&
        data.paused_at &&
        !data.archived_at &&
        !data.is_default &&
        !data.published_version_id &&
        data.system_prompt === r.instrucoes,
    );
    const { data: v } = await c.db
      .from("ai_agent_versions")
      .select(
        "status,version_number,channel_session_id,system_prompt,followup,provider,model,tool_ids,pipeline_ids",
      )
      .eq("organization_id", c.org)
      .eq("agent_id", p.id)
      .single()
      .throwOnError();
    exigir(
      v.status === "draft" &&
        v.version_number === 1 &&
        !v.channel_session_id &&
        v.system_prompt === r.instrucoes &&
        v.provider + "/" + v.model === data.model,
    );
    igual(v.tool_ids, r.ferramentas ?? []);
    igual(v.pipeline_ids ?? [], p.destino ? [p.destino.funil.id] : []);
    igual(v.followup, {
      enabled: false,
      flow_pointer_ids: p.fluxo_id ? [p.fluxo_id] : [],
      send_window: null,
    });
    versao = data.updated_at;
  } else if (r.recurso === "fluxo") {
    const { data } = await c.db
      .from("followup_flow_pointers")
      .select(
        "name,draft_graph,status,active_version_id,trigger_config,handoff_policy,send_when_assigned,surface,updated_at",
      )
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .single()
      .throwOnError();
    exigir(
      data.name === r.nome &&
        data.status === "draft" &&
        !data.active_version_id &&
        data.surface === "followup" &&
        data.handoff_policy === "pause" &&
        !data.send_when_assigned,
    );
    igual(data.draft_graph, desenharFluxo(r));
    igual(data.trigger_config, { kind: "manual", cancel_on_reply: true });
    versao = data.updated_at;
  } else {
    const { data } = await c.db
      .from("automation_rules")
      .select("name,trigger_event,trigger_config,conditions,actions,is_active,updated_at")
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .single()
      .throwOnError();
    const { is_active, updated_at, ...campos } = data;
    exigir(!is_active);
    if (r.recorte) igual(await resolverRecorte(c, r.recorte), p.destino);
    await conferirSaida(c, p);
    igual(campos, montarRegra(r, p.fluxo_id, p.destino, p.canal_saida, p.captacao));
    if (p.captacao) {
      const casos = ensaiarCaptacao(campos);
      exigir(
        casos?.entrada_correta &&
          !casos.outra_entrada &&
          !casos.sem_origem &&
          !casos.outro_funil &&
          casos.sem_etiqueta === !r.etiqueta,
        invalido,
      );
    }
    const { conditions } = createAutomationRuleSchema.parse(campos);
    // Testa o filtro RELIDO pelo avaliador nativo. Sem emitir evento nem executar ação.
    exigir(
      evaluateConditions(conditions, {
        contact: {
          tags: [
            r.etiqueta,
            ...(r.efeito.acao === "primeira_mensagem" ? [r.efeito.autorizacao] : []),
          ].filter(Boolean),
          phone_number: "exemplo",
        },
        lead: { pipeline_id: p.destino?.funil.id },
        event: {
          to_stage_id: p.destino?.etapa?.id,
          added_tags: [r.efeito.acao === "primeira_mensagem" ? r.efeito.autorizacao : r.etiqueta],
        },
      }) && !evaluateConditions(conditions, { contact: { tags: [] } }),
      invalido,
    );
    versao = updated_at;
  }
  exigir(!p.versao || versao === p.versao);
  return { id: p.id, versao };
}

function recorteDaRotina(r: Rotina) {
  if (r.recurso === "agente" && r.funil) return { funil: r.funil, etapa: null };
  return r.recurso === "automacao" ? r.recorte : null;
}

/** Confere o destino salvo e o acesso atual antes de voltar a mostrar uma revisão. */
export async function revalidarRascunho(c: ContextoPlano, p: Rascunho, renovar: boolean) {
  const presente = await existe(c, p);
  await conferirSaida(c, p);
  const r = p.conteudo;
  let atual = p;
  const recorte = recorteDaRotina(r);
  if (recorte) {
    const destino = await resolverRecorte(c, recorte);
    exigir(destino.funil.id === p.destino?.funil.id && destino.etapa?.id === p.destino.etapa?.id);
    if (!renovar || presente) igual(destino, p.destino);
    atual = { ...p, destino };
  }
  if (r.recurso === "agente" && r.ferramentas?.length) {
    const { validarFerramentasDoRascunho } = await import("../implantacao");
    await validarFerramentasDoRascunho(c.org, r.ferramentas);
  }
  if (presente) await verificarRascunho(c, p);
  else exigir(!p.versao);
  return atual;
}

/** Reúne as partes antes de resolver nomes, dependências e permissões. */
export function reunirRascunhosDoPedido(partes: PedidoDeRotina[]): PedidoDeRotina {
  const recursos = partes.flatMap((parte) => parte.recursos);
  exigir(
    pedidoDeRotina.shape.recursos.safeParse(recursos).success,
    "Divida os rascunhos em revisões de até quatro recursos.",
  );
  const existentes = partes.flatMap((parte) => parte.fluxos_existentes ?? []);
  exigir(
    recursos.length + existentes.length <= 4,
    "Divida os rascunhos em revisões de até quatro recursos.",
  );
  const objetivo = [...new Set(partes.map((parte) => parte.objetivo))].join(" · ");
  exigir(
    pedidoDeRotina.shape.objetivo.safeParse(objetivo).success,
    "Resuma o objetivo dos rascunhos em uma frase para a revisão.",
  );
  return { objetivo, recursos, ...(existentes.length ? { fluxos_existentes: existentes } : {}) };
}

export async function proporRotina(
  org: string,
  usuario: string,
  requestId: string,
  pedido: PedidoDeRotina,
) {
  try {
    const c = { org, usuario, requestId, db: await createClient() };
    const { recursos, fluxos_existentes = [] } = pedidoDeRotina.parse(pedido);
    exigir(
      recursos.length + fluxos_existentes.length <= 4,
      "Divida os rascunhos em revisões de até quatro recursos.",
    );
    const anteriores: Extract<Passo, { tipo: "espera" | "usar_fluxo" }>[] = [];
    const nomes = new Set(recursos.filter((r) => r.recurso === "fluxo").map((r) => nome(r.nome)));
    for (const existente of fluxos_existentes) {
      exigir(!nomes.has(nome(existente.nome)), "Há passos repetidos. Revise o pedido.");
      nomes.add(nome(existente.nome));
      anteriores.push(await prepararFluxoExistente(c, existente));
    }
    const passos = ordenarRotina(org, pedido, new Map(anteriores.map((p) => [p.nome, p.id])));
    exigir(
      anteriores.every((p) => p.tipo !== "usar_fluxo" || passos.some((s) => s.fluxo_id === p.id)),
      semFluxo,
    );
    for (const passo of passos) {
      const jaExiste = await existe(c, passo);
      if (passo.conteudo.recurso === "agente" && passo.conteudo.ferramentas?.length) {
        const { validarFerramentasDoRascunho } = await import("../implantacao");
        await validarFerramentasDoRascunho(org, passo.conteudo.ferramentas);
      }
      if (
        passo.conteudo.recurso === "automacao" &&
        passo.conteudo.efeito.acao === "primeira_mensagem"
      ) {
        const canal = await resolverCanalDeSaida(c, passo.conteudo.efeito.canal);
        passo.canal_saida = { ...canal, primeiro_contato: true };
      }
      const recorte = recorteDaRotina(passo.conteudo);
      if (recorte) {
        passo.destino = await resolverRecorte(c, recorte);
      }
      if (passo.conteudo.recurso === "automacao") {
        if (passo.conteudo.efeito.acao === "tarefa_de_entrada")
          passo.captacao = await resolverTarefaDaEntrada(c, passo);
        montarRegra(
          passo.conteudo,
          passo.fluxo_id,
          passo.destino,
          passo.canal_saida,
          passo.captacao,
        );
      }
      if (jaExiste) {
        try {
          passo.versao = (await verificarRascunho(c, passo)).versao;
        } catch (e) {
          if (e instanceof Impedimento) throw new Impedimento(duplicado);
          throw e;
        }
      }
    }
    return {
      plano: montarRevisao({
        id: randomUUID(),
        org,
        usuario,
        fuso: "UTC",
        vence: new Date(Date.now() + 15 * 60000).toISOString(),
        objetivo: pedido.objetivo,
        passos: [...anteriores, ...passos],
        conferidos: [],
        publico: null,
      }),
    };
  } catch (e) {
    return { erro: e instanceof Impedimento ? e.message : invalido };
  }
}

export async function criarRascunho(
  c: ContextoPlano,
  p: Rascunho,
  origem: string,
  antes: () => Promise<void>,
) {
  const r = p.conteudo;
  // Uma resposta perdida ou duas abas com o mesmo plano resultam na mesma PK.
  // Se o recurso existir, só a releitura decide se atende à revisão.
  if (await existe(c, p)) return;
  exigir(!p.versao);
  const req = (rota: string, dados: unknown) =>
    new NextRequest(new URL("/api/v1/" + rota, origem), {
      method: "POST",
      body: JSON.stringify(dados),
    });
  const params = Promise.resolve({});
  const revisao = { empresa: c.org, usuario: c.usuario, id: p.id };
  let res: Response;
  if (r.recurso === "fluxo") {
    const { POST } = await import("@/app/api/v1/ai/followup-flows/route");
    await antes();
    res = await POST(req("ai/followup-flows", { name: r.nome }), {
      params,
      revisao: { ...revisao, grafo: desenharFluxo(r) },
    });
  } else if (r.recurso === "automacao") {
    const { POST } = await import("@/app/api/v1/automation-rules/route");
    await antes();
    if (r.recorte) igual(await resolverRecorte(c, r.recorte), p.destino);
    await conferirSaida(c, p);
    res = await POST(
      req("automation-rules", montarRegra(r, p.fluxo_id, p.destino, p.canal_saida, p.captacao)),
      {
        params,
        revisao,
      },
    );
  } else {
    const { POST } = await import("@/app/api/v1/ai/agents/route");
    await antes();
    if (r.funil) igual(await resolverRecorte(c, { funil: r.funil, etapa: null }), p.destino);
    res = await POST(req("ai/agents", { name: r.nome, system_prompt: r.instrucoes }), {
      params,
      revisao: {
        ...revisao,
        materiais: [],
        fluxo: p.fluxo_id,
        ferramentas: r.ferramentas,
        funil: p.destino?.funil.id,
      },
    });
  }
  if (!res.ok) {
    if (r.recurso === "agente" && res.status === 422)
      throw new Impedimento(
        "O CRM recusou o rascunho. Confira as instruções e a configuração em IA › Provedores.",
      );
    throw new Impedimento("O CRM recusou este passo. Revise os campos e as permissões pela tela.");
  }
}
