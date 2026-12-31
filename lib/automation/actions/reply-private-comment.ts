/**
 * Resposta privada a quem comentou no Instagram (#5932).
 * A ingestão deduplica o evento. Cada ação pode fazer um pedido, inclusive
 * em outra regra ou numa execução retomada. A recusa fica no próprio recibo.
 */
import { contatoPodeTestar, preGoLiveAtivo } from "@/lib/ai/elegibilidade/pre-go-live";
import { registerAction } from "@/lib/automation/actions";
import {
  CAMPOS_DO_CONTATO,
  condicoesDeCampo,
  conditionsSchema,
  evaluateConditions,
} from "@/lib/automation/conditions";
import { carregarFatosDoContato } from "@/lib/automation/fatos-do-contato";
import { GATILHO_COMENTARIO } from "@/lib/automation/gatilho-do-comentario";
import { checarGuardasDoContatoSemTelefone } from "@/lib/automation/guarda-do-contato";
import { horasDoIntervaloNaConfig } from "@/lib/automation/limite-por-contato";
import { opcoesDoRender } from "@/lib/automation/opcoes-do-render";
import { recorteDoGatilhoCasa } from "@/lib/automation/recorte-do-gatilho";
import {
  type MotivoDaRespostaPrivada,
  statusDoMotivoDaRespostaPrivada,
} from "@/lib/automation/reply-private-comment-motivos";
import { renderTemplate } from "@/lib/automation/template";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { SOCIAL_PROVIDER } from "@/lib/channels/social/catalog";
import {
  lerSessaoDaResposta,
  prepararRespostaPrivadaComentario,
} from "@/lib/channels/social/resposta-privada";
import { ehOperante } from "@/lib/organizacao/operante";

const tipo = "reply_private_comment";
const JANELA_DA_RESPOSTA_MS = 7 * 24 * 60 * 60 * 1000;

const texto = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

function recusa(resultado: {
  motivo: MotivoDaRespostaPrivada;
  statusHttp?: number | null;
  retryAfterSeconds?: number | null;
}): ActionResultDetail {
  const status = statusDoMotivoDaRespostaPrivada(resultado.motivo);
  return {
    type: tipo,
    status: status,
    ...(status === "failed" ? { error: resultado.motivo } : {}),
    detail: {
      reason: resultado.motivo,
      ...(resultado.statusHttp != null ? { upstream_status: resultado.statusHttp } : {}),
      ...(resultado.retryAfterSeconds != null
        ? { retry_after_seconds: resultado.retryAfterSeconds }
        : {}),
    },
  };
}

// A configuração pode mudar durante o preparo. Lemos as duas medidas junto
// com a regra, cada consulta limitada a uma linha do mesmo contato e regra.
async function lerHistorico({ admin, organizationId, ruleId }: ActionCtx, contactId: string) {
  const execucoes = () =>
    admin
      .from("automation_rule_runs")
      .select("created_at")
      .eq("organization_id", organizationId)
      .eq("rule_id", ruleId)
      .eq("contact_id", contactId);
  const [qualquer, ultima, reserva] = await Promise.all([
    execucoes().limit(1),
    execucoes()
      .in("status", ["success", "partial"])
      .order("created_at", { ascending: false })
      .limit(1),
    admin
      .from("automation_rule_contact_claims")
      .select("event_id")
      .eq("organization_id", organizationId)
      .eq("rule_id", ruleId)
      .eq("contact_id", contactId)
      .maybeSingle(),
  ]);
  return { qualquer, ultima, reserva };
}

async function execute(ctx: ActionCtx): Promise<ActionResultDetail> {
  const { admin, organizationId, event, actionIndex } = ctx;
  const payload = event.payload;
  const commentId = texto(payload?.comment_id);
  const postId = texto(payload?.post_id);
  const channelSessionId = texto(payload?.channel_session_id);
  const contactId = texto(payload?.contact_id);
  if (
    event.event_type !== GATILHO_COMENTARIO ||
    event.organization_id !== organizationId ||
    !commentId ||
    !postId ||
    !channelSessionId ||
    !contactId
  ) {
    return recusa({ motivo: "evento_sem_comentario" });
  }

  const identidade = (ctx.context.contact as { id?: unknown } | undefined)?.id;
  if (!identidade) return { type: tipo, status: "skipped", detail: { reason: "no_contact" } };
  if (identidade !== contactId || (event.entity_id && event.entity_id !== contactId)) {
    return recusa({ motivo: "comentario_divergente" });
  }

  // buildContext já hidratou o fuso da organização, mesmo se a saudação
  // só aparecer numa edição do texto durante a busca da credencial.
  const { fuso } = opcoesDoRender(ctx.context);
  const preparo = await prepararRespostaPrivadaComentario(admin, {
    organizationId,
    channelSessionId,
    postId,
    commentId,
  });
  if (!preparo.ok) return recusa(preparo);

  // Última rodada de leituras. São consultas paralelas, sem transação com o
  // HTTP. Inclui agenda e follow-up porque a edição pode introduzir condições
  // que o motor não precisou avaliar quando selecionou a regra.
  const [comentario, regra, ficha, org, sessao, fatos, historico] = await Promise.all([
    admin
      .from("channel_comments")
      .select(
        "id, organization_id, channel_session_id, provider, platform, post_id, external_id, author_id, contact_id, comment_created_at",
      )
      .eq("organization_id", organizationId)
      .eq("provider", SOCIAL_PROVIDER)
      .eq("external_id", commentId)
      .maybeSingle(),
    admin
      .from("automation_rules")
      .select("id, is_active, trigger_event, trigger_config, conditions, actions")
      .eq("organization_id", organizationId)
      .eq("id", ctx.ruleId)
      .maybeSingle(),
    admin
      .from("contacts")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("id", contactId)
      .maybeSingle(),
    admin.from("organizations").select("status").eq("id", organizationId).maybeSingle(),
    lerSessaoDaResposta(admin, organizationId, channelSessionId),
    carregarFatosDoContato(admin, organizationId, contactId),
    lerHistorico(ctx, contactId),
  ]);

  const linha = comentario.data;
  if (comentario.error) return recusa({ motivo: "internal_error" });
  if (!linha) return recusa({ motivo: "comentario_nao_encontrado" });
  if (
    !texto(linha.id) ||
    linha.organization_id !== organizationId ||
    linha.provider !== SOCIAL_PROVIDER ||
    linha.platform !== "instagram" ||
    linha.external_id !== commentId ||
    linha.post_id !== postId ||
    linha.channel_session_id !== channelSessionId ||
    linha.contact_id !== contactId
  ) {
    return recusa({ motivo: "comentario_divergente" });
  }
  if (linha.author_id === "removido") return recusa({ motivo: "comentario_autor_removido" });

  if (regra.error) return recusa({ motivo: "regra_indisponivel" });
  const atual = regra.data;
  if (!atual) return recusa({ motivo: "regra_nao_encontrada" });
  if (atual.is_active !== true) return recusa({ motivo: "regra_parada" });
  const acao =
    Array.isArray(atual.actions) && actionIndex !== undefined
      ? atual.actions[actionIndex]
      : undefined;
  if (acao?.type !== tipo) return recusa({ motivo: "regra_sem_acao" });

  if (ficha.error) return recusa({ motivo: "contato_indisponivel" });
  const guarda = checarGuardasDoContatoSemTelefone(ficha.data ?? undefined);
  if (!guarda.ok) return { type: tipo, status: "skipped", detail: { reason: guarda.reason } };
  if (org.error) return recusa({ motivo: "org_indisponivel" });
  if (!ehOperante(org.data?.status)) return recusa({ motivo: "org_parada" });
  if (!sessao.ok) return recusa(sessao);
  if (sessao.accountId !== preparo.accountId) return recusa({ motivo: "canal_indisponivel" });
  if (
    preGoLiveAtivo(sessao.metadata) &&
    !contatoPodeTestar(
      {
        telefone: guarda.contact.phone_number,
        identidadeSocial: guarda.contact.social_identity,
      },
      sessao.metadata,
    )
  ) {
    return recusa({ motivo: "fora_da_lista_de_teste" });
  }

  // A ficha inteira substitui a do motor, inclusive campos apagados.
  const contexto = { ...ctx.context, event: payload, contact: ficha.data };
  const condicoes = conditionsSchema.safeParse(atual.conditions);
  if (
    atual.trigger_event !== GATILHO_COMENTARIO ||
    !recorteDoGatilhoCasa(GATILHO_COMENTARIO, atual.trigger_config, payload, {}) ||
    !condicoes.success
  ) {
    return recusa({ motivo: "regra_nao_aplicavel" });
  }
  // O avaliador trata um fato desconhecido como falso. Confira todos os
  // campos usados antes que outra condição de um grupo "any" possa aprovar.
  for (const { field } of condicoesDeCampo(condicoes.data)) {
    if (field === CAMPOS_DO_CONTATO.followUpVivo && fatos.inscricao_viva === null) {
      return recusa({ motivo: "followup_indisponivel" });
    }
    if (field === CAMPOS_DO_CONTATO.horarioMarcado && fatos.horarios === null) {
      return recusa({ motivo: "agenda_do_contato_indisponivel" });
    }
  }
  if (!evaluateConditions(condicoes.data, contexto, fatos)) {
    return recusa({ motivo: "regra_nao_aplicavel" });
  }

  // Como no motor, o intervalo prevalece e só conta sucesso ou execução
  // parcial. Para uma vez, qualquer recibo conta, mas a reserva pode ser nossa.
  const horas = horasDoIntervaloNaConfig(atual.trigger_config);
  const { qualquer, ultima, reserva } = historico;
  if (horas !== null) {
    if (ultima.error) return recusa({ motivo: "historico_da_regra_indisponivel" });
    if (ultima.data[0]) {
      const quando = Date.parse(ultima.data[0].created_at);
      if (!Number.isFinite(quando)) return recusa({ motivo: "historico_da_regra_indisponivel" });
      if (quando >= Date.now() - horas * 3_600_000) {
        return recusa({ motivo: "intervalo_por_contato" });
      }
    }
  } else if (atual.trigger_config?.uma_vez_por_contato === true) {
    if (qualquer.error || reserva.error) {
      return recusa({ motivo: "historico_da_regra_indisponivel" });
    }
    if (qualquer.data.length || (reserva.data && reserva.data.event_id !== event.id)) {
      return recusa({ motivo: "uma_vez_por_contato" });
    }
  }

  const template = texto(acao.config?.template);
  if (!template) return recusa({ motivo: "missing_config" });
  const instante = new Date();
  const criadoEm = Date.parse(linha.comment_created_at ?? "");
  if (!Number.isFinite(criadoEm) || criadoEm > instante.getTime()) {
    return recusa({ motivo: "data_do_comentario_invalida" });
  }
  if (instante.getTime() - criadoEm >= JANELA_DA_RESPOSTA_MS) {
    return recusa({ motivo: "janela_de_7_dias_expirada" });
  }
  const mensagem = renderTemplate(template, contexto, undefined, { instante, fuso }).trim();
  if (!mensagem) return recusa({ motivo: "texto_da_resposta_vazio" });
  const resultado = await preparo.enviar(mensagem);
  if (!resultado.enviado) return recusa(resultado);
  return { type: tipo, status: "success", detail: { message_id: resultado.messageId } };
}

registerAction({ type: tipo, execute });
