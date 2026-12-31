import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { triggerConfigSchema, type FollowupFlowSurface } from "@/lib/followup/api-schemas";
import { carregaEtapasCitadas } from "@/lib/followup/etapas-citadas";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import { carregaModelosCitados } from "@/lib/followup/modelos-citados";
import { publishFollowupFlowVersion } from "@/lib/followup/publish";
import {
  algumCanalExigeModeloForaDaJanela,
  proximosDoGrafo,
  validateFlowForPublish,
  type PublishValidationWarning,
  type RoteiroDoPublish,
} from "@/lib/followup/validate-publish";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import { CONFLITO_DO_RASCUNHO } from "@/lib/visual/versao-do-rascunho";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `t` é o tradutor da borda; sem ele a frase sai em português. */
interface CtxDaPublicacao {
  orgId: string;
  requestId: string;
  t?: (texto: string) => string;
}

/**
 * Tudo o que se confere antes de publicar um fluxo, sem escrever nada: a tela publica
 * por aqui, e a prévia de uma proposta pergunta o mesmo de um fluxo que ainda não
 * existe. Recusa sai como `ApiError`, com o código e a frase da tela.
 */
export async function conferirFluxoParaPublicar(
  admin: SupabaseClient,
  ctx: CtxDaPublicacao,
  fluxo: { id: string; draft_graph: unknown; trigger_config: unknown; surface?: string | null },
): Promise<{ graph: FlowGraph; avisos: PublishValidationWarning[] }> {
  const { orgId } = ctx;
  const t = ctx.t ?? ((texto: string) => texto);
  const recusa = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
    new ApiError(status, code, details, ctx.requestId, message);

  // Roteiro de atendimento: só existe com o módulo ligado (mesma resposta de
  // quem não tem a porta), e só começa por palavra-gatilho ou roteador — nunca
  // pelo relógio. Gatilho de relógio num roteiro criaria enrollment que o banco
  // recusa (`trg_enrollment_superficie_coerente`, 0394); a recusa é AQUI, com
  // uma pessoa na tela para corrigir.
  const surface = (fluxo.surface ?? "followup") as FollowupFlowSurface;
  if (surface === "atendimento") {
    if (!(await moduloLigado(admin, "fluxos_atendimento"))) {
      throw recusa(404, "not_found", t("Fluxo não encontrado."));
    }
    const kind = (fluxo.trigger_config as { kind?: string } | null)?.kind ?? "manual";
    if (kind !== "manual") {
      throw recusa(
        422,
        "trigger_kind_not_implemented",
        t("Roteiro de atendimento começa por palavra-gatilho ou pelo roteador, não por gatilho de follow-up."),
      );
    }
  }

  // ⚠️ ALLOWLIST, NÃO DENYLIST — e a diferença não é estilo.
  //
  // A versão anterior recusava UM literal (`conversation_end`) e deixava passar
  // qualquer outro. Só que `trigger_config` é `jsonb` SEM CHECK, e este publish
  // lê a linha CRUA do banco — não passa pelo Zod do PATCH. Então uma linha
  // escrita por SQL à mão, por um clone open-source, ou por uma versão futura do
  // produto, publicava `status='active'` e nunca enrollava ninguém: fluxo morto
  // com cara de vivo, que é o desfecho exato que este bloco existe para impedir.
  //
  // Kind entra neste conjunto só DEPOIS de ter motor de enrollment vivo:
  // `manual`/`webhook` (POST enroll + ação de regra), `silence` (silence-sweep),
  // `stage_change` (gatilho-etapa), `case_opened` (gatilho-caso),
  // `appointment_no_show` (followup-gatilho-presenca.v1, confirmação humana),
  // `inbound_after_silence` (gatilho-retorno, cliente que voltou) e
  // `lead_created` (gatilho-lead, negócio que acabou de nascer).
  const KINDS_COM_MOTOR = new Set(["manual", "webhook", "silence", "stage_change", "case_opened", "appointment_no_show", "inbound_after_silence", "lead_created", "payment_link_sent"]);
  const trigger = (fluxo.trigger_config ?? { kind: "manual" }) as {
    kind?: string;
    params?: { stage_id?: string };
  };
  const triggerKind = trigger.kind ?? "manual";
  if (!KINDS_COM_MOTOR.has(triggerKind)) {
    throw recusa(422, "trigger_kind_not_implemented", `O gatilho «${triggerKind}» não está disponível — use Etapa do funil, Silêncio ou Manual.`);
  }

  // ⚠️ ETAPA QUE NÃO EXISTE MAIS É FLUXO MORTO COM CARA DE VIVO. O gatilho casa
  // o `to_stage_id` do evento com este `stage_id`: apontando para etapa apagada,
  // arquivada ou de outra org, o pointer fica `active` e nunca enrolla ninguém —
  // exatamente o desfecho que o bloqueio acima existe para evitar. A recusa é
  // aqui, no momento em que há um humano na tela para corrigir.
  if (triggerKind === "stage_change") {
    const stageId = trigger.params?.stage_id;
    if (!stageId || !UUID_RX.test(stageId)) {
      throw recusa(422, "trigger_stage_missing", t("Escolha a etapa do funil que dispara este fluxo antes de publicar."));
    }
    const { data: stage, error: stageErr } = await admin
      .from("crm_stages")
      .select("id, name, is_archived")
      .eq("id", stageId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (stageErr) throw recusa(500, "internal_error", stageErr.message);
    if (!stage) {
      throw recusa(422, "trigger_stage_not_found", t("A etapa escolhida para o gatilho não existe mais neste funil — escolha outra."));
    }
    if (stage.is_archived) {
      throw recusa(422, "trigger_stage_archived", `A etapa «${stage.name}» está arquivada e nunca receberia um negócio — escolha uma etapa ativa.`);
    }
  }

  if (!fluxo.draft_graph) {
    throw recusa(422, "validation_failed", t("Fluxo não tem rascunho pronto para publicar."), {
      errors: [
        {
          node_id: null,
          code: "no_trigger",
          message: t("draft_graph ausente — monte o fluxo antes de publicar."),
        },
      ],
    });
  }

  const graph = fluxo.draft_graph as unknown as FlowGraph;
  // A regra de etapa guarda o `stage_id`, e só o banco diz se a etapa existe e
  // está ativa — sem esta leitura, uma regra que nunca decide publicaria calada.
  const citadas = await carregaEtapasCitadas(admin, orgId, graph.nodes);
  if (!citadas.ok) throw recusa(500, "internal_error", citadas.mensagem);
  // O motor lança a cada envio quando o modelo do passo não existe NESTA org
  // (fluxo importado de outra conta, ou modelo apagado) — seguimento do #3056.
  const modelos = await carregaModelosCitados(admin, orgId, graph.nodes);
  if (!modelos.ok) throw recusa(500, "internal_error", modelos.mensagem);
  // Roteiro: para onde os OUTROS roteiros ativos encadeiam — para recusar a
  // publicação que fecharia um ciclo A → B → A (revisão do #1573).
  let roteiro: RoteiroDoPublish | undefined;
  if (surface === "atendimento") {
    const { data: ativos, error: ativosErr } = await admin
      .from("followup_flow_pointers")
      .select("id, name, active_version_id")
      .eq("organization_id", orgId)
      .eq("surface", "atendimento")
      .eq("status", "active")
      .neq("id", fluxo.id);
    if (ativosErr) throw recusa(500, "internal_error", ativosErr.message);
    const versoes = (ativos ?? []).flatMap((r) => (r.active_version_id ? [r.active_version_id as string] : []));
    const grafos = new Map<string, unknown>();
    if (versoes.length > 0) {
      const { data: vs, error: vsErr } = await admin
        .from("followup_flow_versions")
        .select("id, graph")
        .eq("organization_id", orgId)
        .in("id", versoes);
      if (vsErr) throw recusa(500, "internal_error", vsErr.message);
      for (const v of vs ?? []) grafos.set(v.id as string, v.graph);
    }
    roteiro = {
      pointerId: fluxo.id,
      encadeamentos: new Map(
        (ativos ?? []).map((r) => [
          r.id as string,
          { nome: r.name as string, proximos: proximosDoGrafo(grafos.get(r.active_version_id as string)) },
        ]),
      ),
    };
  }
  // O plano B da mensagem por IA só existe para canal que EXIGE modelo aprovado
  // fora da janela: precisa da regra da janela E de um catálogo aprovado para
  // oferecer. Uma organização sem esse canal não tem modelo aprovado para
  // escolher, e exigir o plano B dela travaria o publish (revisão do #1729). A
  // régua inteira mora em `algumCanalExigeModeloForaDaJanela` — inclusive o
  // #3109, em que o canal social fecha a janela mas não tem catálogo nenhum.
  const { data: conexoes, error: conexoesErr } = await admin
    .from("channel_sessions")
    .select("provider")
    .eq("organization_id", orgId)
    .is("archived_at", null);
  if (conexoesErr) throw recusa(500, "internal_error", conexoesErr.message);
  const exigeModeloForaDaJanela = algumCanalExigeModeloForaDaJanela(
    (conexoes ?? []).map((c) => c.provider as string | null),
  );
  // O gatilho entra só pelos AVISOS (`avisosDoGatilho`): nenhuma recusa
  // depende dele, e um `trigger_config` que não parseia não pode travar a
  // publicação de um grafo válido — vira ausência, que é "nada a avisar".
  const gatilho = triggerConfigSchema.safeParse(fluxo.trigger_config);
  // #5346 — as chaves de campo de data dos funis da conta, para a espera por
  // data publicar só apontando para campo que existe. Consulta própria filtrada
  // pela organização (o embed não conferiria a org no ramo service-role, mesma
  // razão de `carregaEtapasCitadas`). Erro de leitura vira ausência: a régua que
  // precisa do banco não confere o que não leu, mas `key` vazia continua
  // reprovada sem ela.
  const { data: funisParaData } = await admin
    .from("crm_pipelines")
    .select("settings")
    .eq("organization_id", orgId);
  const camposDeData = funisParaData
    ? new Set(
        funisParaData
          .flatMap((f) => camposDoFunil((f.settings ?? null) as Record<string, unknown> | null))
          .filter((c) => c.type === "date" && c.escopo !== "contato")
          .map((c) => c.key),
      )
    : undefined;
  const validation = validateFlowForPublish(graph, {
    etapas: citadas.etapas,
    surface,
    roteiro,
    exigeModeloForaDaJanela,
    modelos: modelos.modelos,
    ...(camposDeData ? { camposDeData } : {}),
    ...(gatilho.success ? { trigger: gatilho.data } : {}),
  });
  if (!validation.ok) {
    throw recusa(422, "validation_failed", t("Fluxo reprovado na validação de publish."), {
      // `t()` degrada para o português quando a frase não tem tradução.
      errors: validation.errors.map((e) => ({ ...e, message: t(e.message) })),
    });
  }
  return { graph, avisos: validation.warnings ?? [] };
}

export async function publicarFluxo(
  admin: SupabaseClient,
  ctx: CtxDaPublicacao & { userId: string },
  entrada: { pointerId: string; versaoEsperada?: string },
): Promise<{ versionId: string; pointer: Record<string, unknown>; avisos: PublishValidationWarning[] }> {
  const { orgId, requestId } = ctx;
  const { pointerId: id, versaoEsperada } = entrada;
  const t = ctx.t ?? ((texto: string) => texto);
  const recusa = (status: number, code: string, message: string) =>
    new ApiError(status, code, undefined, requestId, message);

  const { data: pointer, error: fetchErr } = await admin
    .from("followup_flow_pointers")
    .select("id, draft_graph, trigger_config, surface, updated_at")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (fetchErr) throw recusa(500, "internal_error", fetchErr.message);
  if (!pointer) throw recusa(404, "not_found", t("Fluxo não encontrado."));
  if (versaoEsperada && versaoEsperada !== pointer.updated_at) {
    throw recusa(409, "conflict", t(CONFLITO_DO_RASCUNHO));
  }

  const { graph, avisos } = await conferirFluxoParaPublicar(admin, ctx, pointer);

  const result = await publishFollowupFlowVersion(admin, {
    orgId,
    pointerId: id,
    graph,
    createdBy: ctx.userId,
    ...(versaoEsperada ? { versaoEsperada } : {}),
  });
  if (!result.ok) {
    if (result.code === "draft_conflict") throw recusa(409, "conflict", t(CONFLITO_DO_RASCUNHO));
    if (result.code === "pointer_not_found") throw recusa(404, "not_found", t("Fluxo não encontrado."));
    throw recusa(500, "internal_error", result.message);
  }

  const { data: updatedPointer, error: reloadErr } = await admin
    .from("followup_flow_pointers")
    .select("id, status, active_version_id, updated_at")
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();
  if (reloadErr || !updatedPointer) {
    throw recusa(500, "internal_error", reloadErr?.message ?? "followup_flow_reload_failed");
  }

  void audit({
    action: "followup_flow.published",
    actorUserId: ctx.userId,
    organizationId: orgId,
    resourceType: "followup_flow_pointer",
    resourceId: id,
    requestId,
    metadata: { version_id: result.version_id },
  });

  return { versionId: result.version_id, pointer: updatedPointer, avisos };
}

/**
 * Aponta o fluxo para uma versão que já foi dele. Só troca `active_version_id`: quem
 * estava desligado continua desligado.
 */
export async function reverterFluxo(
  supabase: SupabaseClient,
  ctx: CtxDaPublicacao & { userId: string },
  entrada: { pointerId: string; versionId: string },
): Promise<Record<string, unknown>> {
  const { orgId, requestId } = ctx;
  const { pointerId: id } = entrada;
  const t = ctx.t ?? ((texto: string) => texto);
  const recusa = (status: number, code: string, message: string) =>
    new ApiError(status, code, undefined, requestId, message);

  const { data: pointer, error: fetchErr } = await supabase
    .from("followup_flow_pointers")
    .select("id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (fetchErr) throw recusa(500, "internal_error", fetchErr.message);
  if (!pointer) throw recusa(404, "not_found", t("Fluxo não encontrado."));

  const { data: version, error: versionErr } = await supabase
    .from("followup_flow_versions")
    .select("id")
    .eq("id", entrada.versionId)
    .eq("organization_id", orgId)
    .eq("pointer_id", id)
    .maybeSingle();
  if (versionErr) throw recusa(500, "internal_error", versionErr.message);
  if (!version) throw recusa(404, "not_found", t("Version não encontrada."));

  const { data: updated, error: updErr } = await supabase
    .from("followup_flow_pointers")
    .update({
      active_version_id: version.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    .select("id, status, active_version_id, updated_at")
    .single();
  if (updErr || !updated) {
    throw recusa(500, "internal_error", updErr?.message ?? "followup_flow_rollback_failed");
  }

  void audit({
    action: "followup_flow.rolled_back",
    actorUserId: ctx.userId,
    organizationId: orgId,
    resourceType: "followup_flow_pointer",
    resourceId: id,
    requestId,
    metadata: { version_id: version.id },
  });

  return updated;
}
