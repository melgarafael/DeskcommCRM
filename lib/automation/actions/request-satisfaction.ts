/**
 * AÇÃO `request_satisfaction` — "Pedir nota de 1 a 5 ao cliente".
 *
 * Até aqui a nota só nascia ao ENCERRAR uma conversa (`pedirSatisfacaoAoEncerrar`).
 * Esta ação deixa uma regra de automação abrir o mesmo pedido — o hotel no
 * check-out, a clínica depois da consulta — pelo MESMO caminho
 * (`pedirSatisfacao`): um pedido aberto por conversa, a resposta capturada
 * pela entrada normal do WhatsApp, e o gatilho `satisfaction.rated` quando a
 * nota chega. O laço (nota alta → avaliação pública; nota baixa → tarefa) são
 * outras regras, sobre esse gatilho.
 *
 * ─── Em qual conversa ──────────────────────────────────────────────────────
 *
 * A mais recente do contato (`last_message_at`), filtrada pela organização.
 * Com `channel_session_id` na config, a mais recente DAQUELE número: um
 * hóspede que fala com o hotel e com outra unidade da mesma empresa recebe a
 * pergunta na conversa do hotel. Sem conversa, a ação pula — ela não abre
 * conversa nova (pedir nota a quem nunca falou com a empresa não é pesquisa).
 *
 * ─── A ordem das guardas é a de `send-whatsapp.ts` ─────────────────────────
 *
 * Guarda do contato primeiro (bloqueado, sem telefone, recusa registrada), depois
 * a janela de envio do número e o limite diário. Contato que seria recusado de
 * qualquer jeito NÃO adia o evento: ele cai no `execute` e vira `skipped` com o
 * motivo. Fora da janela, o EVENTO INTEIRO espera (`postponeUntil`) — nenhum
 * pedido nasce antes de a pergunta poder sair.
 *
 * ─── A regra é o opt-in ────────────────────────────────────────────────────
 *
 * A opção de satisfação da empresa (`settings.satisfacao.ligado`) governa a
 * pergunta do ENCERRAMENTO. Aqui quem decidiu perguntar foi quem montou a
 * regra, então ela não é exigida; a janela de resposta e a pergunta padrão
 * continuam as da empresa quando a regra não traz a sua.
 */
import { pedirSatisfacao, type DesfechoDoPedido } from "@/lib/atendimento/satisfacao";
import { registerAction } from "@/lib/automation/actions";
import {
  checarGuardasDeContato,
  checarGuardasDeContatoNaSessao,
  checarGuardasDeContatoSemTelefone,
} from "@/lib/automation/guarda-do-contato";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { renderTemplate } from "@/lib/automation/template";
import { checkDailyLimit, espacarEnvio } from "@/lib/automation/throttle";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";

const TIPO = "request_satisfaction";

interface ConversaDoPedido {
  id: string;
  channel_session_id: string | null;
}

function numeroDaConfig(config: Record<string, unknown>): string | null {
  return typeof config.channel_session_id === "string" && config.channel_session_id.trim()
    ? config.channel_session_id.trim()
    : null;
}

/** A conversa mais recente do contato (daquele número, quando a regra escolheu um). */
async function conversaDoContato(
  ctx: ActionCtx,
  contactId: string,
  numero: string | null,
): Promise<ConversaDoPedido | null> {
  let consulta = ctx.admin
    .from("conversations")
    .select("id, channel_session_id")
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contactId);
  if (numero) consulta = consulta.eq("channel_session_id", numero);
  const { data, error } = await consulta
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`conversa_do_contato: ${error.message}`);
  return (data as ConversaDoPedido | null) ?? null;
}

type PreparoDaGuarda =
  | { ok: false; resultado: ActionResultDetail }
  | { ok: true; contactId: string; conversa: ConversaDoPedido | null };

/**
 * O bloqueio da guarda, nas palavras do recibo. Um ponto só, escrito como
 * resultado de ação: `guarda.reason` é motivo dinâmico, e a catraca de
 * `tests/unit/motivo-de-parada-tem-frase.test.ts` o confere pela origem
 * declarada em `ORIGENS` (os códigos vêm de `guarda-do-contato.ts`).
 */
function recusaDaGuarda(guarda: { reason: string }): PreparoDaGuarda {
  return { ok: false, resultado: { type: TIPO, status: "skipped", detail: { reason: guarda.reason } } };
}

/**
 * A guarda do contato + a conversa escolhida. Só o contato com
 * `social_identity` precisa ler a sessão da conversa ANTES de decidir: é nela
 * que a guarda sem telefone passa a valer (#6508). Sem `social_identity`, a
 * guarda estrita roda antes e sem leitura, como sempre.
 */
async function prepararGuardaEConversa(
  ctx: ActionCtx,
  config: Record<string, unknown>,
): Promise<PreparoDaGuarda> {
  const ficha = ctx.context.contact as { social_identity?: unknown } | undefined;
  const social = typeof ficha?.social_identity === "string" && ficha.social_identity.trim() !== "";
  if (!social) {
    const guarda = checarGuardasDeContato(ctx);
    if (!guarda.ok) return recusaDaGuarda(guarda);
    const conversa = await conversaDoContato(ctx, guarda.contact.id, numeroDaConfig(config));
    return { ok: true, contactId: guarda.contact.id, conversa };
  }
  const pre = checarGuardasDeContatoSemTelefone(ctx);
  if (!pre.ok) return recusaDaGuarda(pre);
  const conversa = await conversaDoContato(ctx, pre.contact.id, numeroDaConfig(config));
  const guarda = await checarGuardasDeContatoNaSessao(ctx, conversa?.channel_session_id ?? null);
  if (!guarda.ok) return recusaDaGuarda(guarda);
  return { ok: true, contactId: guarda.contact.id, conversa };
}

async function postponeUntil(ctx: ActionCtx, config: Record<string, unknown>): Promise<string | null> {
  const preparo = await prepararGuardaEConversa(ctx, config);
  if (!preparo.ok) return null;
  const conversa = preparo.conversa;
  if (!conversa?.channel_session_id) return null;

  const foraDaJanela = await adiarAteAJanelaAbrir(ctx.admin, ctx.organizationId, conversa.channel_session_id);
  if (foraDaJanela) return foraDaJanela;

  const diario = await checkDailyLimit(ctx.admin, ctx.organizationId, conversa.channel_session_id);
  return diario.allowed ? null : (diario.retry_at ?? null);
}

function pulou(reason: string): ActionResultDetail {
  return { type: TIPO, status: "skipped", detail: { reason } };
}

/** O desfecho do pedido, nas palavras do recibo da regra. Literais: a aba Atividade tem frase para cada um. */
function resultadoDoDesfecho(desfecho: DesfechoDoPedido, conversationId: string): ActionResultDetail {
  if (desfecho.pedida) {
    return {
      type: TIPO,
      status: "success",
      detail: { conversation_id: conversationId, pedido_id: desfecho.pedidoId },
    };
  }
  switch (desfecho.motivo) {
    case "ja_pedida":
      return pulou("ja_pedida");
    case "sem_contato":
      return pulou("no_contact");
    case "contato_bloqueado":
      return pulou("contact_blocked");
    case "contato_pessoal":
      return pulou("contato_pessoal");
    case "fora_da_janela":
      return pulou("fora_da_janela_de_envio");
    case "org_parada":
      return pulou("org_parada");
    case "desligada":
      // Não acontece com `exigirOpcaoLigada: false`; tratado para o tipo fechar.
      return pulou("missing_config");
    case "falha_ao_enviar":
      return { type: TIPO, status: "failed", error: "pergunta_nao_enviada" };
    case "erro":
      return { type: TIPO, status: "failed", error: "internal_error" };
  }
}

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  let preparo: PreparoDaGuarda;
  try {
    preparo = await prepararGuardaEConversa(ctx, config);
  } catch {
    return { type: TIPO, status: "failed", error: "internal_error" };
  }
  if (!preparo.ok) return preparo.resultado;
  const conversa = preparo.conversa;
  if (!conversa) return pulou("contato_sem_conversa");

  const modelo = typeof config.pergunta === "string" ? config.pergunta.trim() : "";
  const pergunta = modelo ? renderTemplate(modelo, ctx.context).trim() : null;

  // O mesmo espaçamento por número das outras ações que falam com o cliente:
  // uma leva de check-outs não sai em rajada pelo mesmo número.
  if (conversa.channel_session_id) await espacarEnvio(conversa.channel_session_id);

  const desfecho = await pedirSatisfacao(ctx.admin, {
    organizationId: ctx.organizationId,
    conversationId: conversa.id,
    contactId: preparo.contactId,
    channelSessionId: conversa.channel_session_id,
    exigirOpcaoLigada: false,
    pergunta,
    requestId: `rule:${ctx.ruleId}`,
  });
  return resultadoDoDesfecho(desfecho, conversa.id);
}

registerAction({ type: TIPO, postponeUntil, execute });
