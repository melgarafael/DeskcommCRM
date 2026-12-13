/**
 * Ação `reply_private_comment` (#5932) — responder em privado a quem comentou.
 *
 * ─── O que esta ação é, e o que ela NÃO é ──────────────────────────────────
 *
 * O gatilho `instagram.comment` já existe (#4075): o comentário vira linha em
 * `channel_comments` e evento no log. O que faltava era a SAÍDA que o #4075
 * deixou como último pedido: mandar uma DM para o autor do comentário pela
 * conta que recebeu o comentário. Não é resposta pública no post, e o texto é
 * escrito por quem monta a regra — a IA não escreve nada aqui.
 *
 * ─── A linha do comentário é a fonte da verdade ────────────────────────────
 *
 * O evento traz ids, mas o que decide a conta, o post e o contato é a linha
 * `channel_comments` — e ela é lida SEMPRE com a organização do evento. O
 * evento é conferido CONTRA a linha (sessão, post, contato): um payload
 * trocado não pode fazer a conta A responder um comentário da conta B, nem um
 * comentário antigo ser respondido como se fosse novo.
 *
 * ─── As guardas, na ordem em que falham ────────────────────────────────────
 *
 *   1. o evento é do gatilho certo e tem os ids;
 *   2. a linha existe nesta organização e confere com o evento;
 *   3. há contato (o comentário de próprio perfil nem chega aqui — a ingestão
 *      o descarta antes de gravar linha ou emitir evento);
 *   4. contato bloqueado/recusou e canal desligado/arquivado não recebem nada;
 *   5. a janela de 7 dias do Instagram é conferida na linha;
 *   6. o texto renderizado não pode sair vazio.
 *
 * Depois disso, quem fala com o provedor é `lib/channels/social/resposta-privada.ts`.
 * O executor não conhece caminho HTTP, chave nem nome de provedor.
 *
 * ─── Reentrega e "uma vez por comentário" ─────────────────────────────────
 *
 * A trava de reentrega é a mesma do #4075: `channel_comments` tem chave única
 * por `(organization_id, provider, external_id)` e o evento só nasce quando a
 * linha é INSERIDA. Reentrega do webhook devolve `duplicate` e não cria evento
 * novo. O que a tabela NÃO fecha é a segunda chamada dentro da execução (a
 * mesma regra com a ação duas vezes, duas regras, ou o evento recuperado de um
 * worker que caiu): aí quem decide é o Instagram, que aceita UMA resposta
 * privada por comentário. A segunda tentativa chega como
 * `oportunidade_de_resposta_esgotada` (ou `comentario_ja_respondido`, quando o
 * subcódigo vem) e NÃO vira um segundo envio. Fechar isso no banco exigiria uma
 * coluna de "reserva de envio" + migration, que esta entrega não faz de
 * propósito — está registrado como risco no PR.
 */
import { decidirPreGoLiveDoCanalViaSupabase } from "@/lib/ai/elegibilidade/consulta-pre-go-live";
import { registerAction } from "@/lib/automation/actions";
import { GATILHO_COMENTARIO } from "@/lib/automation/gatilho-do-comentario";
import { checarGuardasDoContatoSemTelefone } from "@/lib/automation/guarda-do-contato";
import { instanteDoEnvio } from "@/lib/automation/instante-do-envio";
import { statusDoMotivoDaRespostaPrivada } from "@/lib/automation/reply-private-comment-motivos";
import { renderTemplate } from "@/lib/automation/template";
import { assertOrgOperante, OrgNaoOperanteError } from "@/lib/organizacao/operante";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { SOCIAL_PROVIDER } from "@/lib/channels/social/catalog";
import { enviarRespostaPrivadaComentario } from "@/lib/channels/social/resposta-privada";

/** Sete dias, em milissegundos — a janela que a Meta impõe à resposta privada. */
const JANELA_DA_RESPOSTA_MS = 7 * 24 * 60 * 60 * 1000;

type LinhaDoComentario = {
  id: string;
  organization_id: string;
  channel_session_id: string;
  provider: string;
  platform: string;
  post_id: string;
  external_id: string;
  author_id: string | null;
  contact_id: string | null;
  comment_created_at: string | null;
};

const texto = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

function linhaDoComentario(data: unknown): LinhaDoComentario | null {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const l = data as Record<string, unknown>;
  const obrigatorios = ["id", "organization_id", "channel_session_id", "provider", "platform", "post_id", "external_id"];
  if (obrigatorios.some((campo) => texto(l[campo]) === null)) return null;
  return {
    id: l.id as string,
    organization_id: l.organization_id as string,
    channel_session_id: l.channel_session_id as string,
    provider: l.provider as string,
    platform: l.platform as string,
    post_id: l.post_id as string,
    external_id: l.external_id as string,
    author_id: texto(l.author_id),
    contact_id: texto(l.contact_id),
    comment_created_at: texto(l.comment_created_at),
  };
}

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  const tipo = "reply_private_comment";

  if (ctx.event.event_type !== GATILHO_COMENTARIO) {
    return { type: tipo, status: "skipped", detail: { reason: "evento_sem_comentario" } };
  }

  const payload =
    ctx.event.payload !== null && typeof ctx.event.payload === "object" && !Array.isArray(ctx.event.payload)
      ? (ctx.event.payload as Record<string, unknown>)
      : {};
  const commentId = texto(payload.comment_id);
  const postIdDoEvento = texto(payload.post_id);
  const sessionIdDoEvento = texto(payload.channel_session_id);
  const contatoDoEvento = texto(payload.contact_id);

  if (!commentId || !postIdDoEvento || !sessionIdDoEvento || !contatoDoEvento) {
    return { type: tipo, status: "skipped", detail: { reason: "evento_sem_comentario" } };
  }

  const template = texto(config.template);
  if (!template) {
    return { type: tipo, status: "failed", error: "missing_config" };
  }

  // A regra pode ter sido desligada/removida depois do match. Relê pelo par
  // organização + id e confere que ESTA ação ainda está na posição executada.
  // Falha fechada: sem a leitura, não há como saber se a atividade continua.
  const { data: regra, error: erroRegra } = await ctx.admin
    .from("automation_rules")
    .select("id, is_active, actions")
    .eq("organization_id", ctx.organizationId)
    .eq("id", ctx.ruleId)
    .maybeSingle();
  if (erroRegra) {
    return {
      type: tipo,
      status: "failed",
      error: "regra_indisponivel",
      detail: { reason: "regra_indisponivel" },
    };
  }
  if (!regra) {
    return { type: tipo, status: "skipped", detail: { reason: "regra_nao_encontrada" } };
  }
  if ((regra as { is_active?: unknown }).is_active !== true) {
    return { type: tipo, status: "skipped", detail: { reason: "regra_parada" } };
  }
  const acoes = Array.isArray((regra as { actions?: unknown }).actions)
    ? ((regra as { actions: Array<{ type?: unknown }> }).actions)
    : [];
  const acaoDaPosicao =
    typeof ctx.actionIndex === "number" ? acoes[ctx.actionIndex] : acoes.find((a) => a.type === tipo);
  if (!acaoDaPosicao || acaoDaPosicao.type !== tipo) {
    return { type: tipo, status: "skipped", detail: { reason: "regra_sem_acao" } };
  }

  const { data, error } = await ctx.admin
    .from("channel_comments")
    .select(
      "id, organization_id, channel_session_id, provider, platform, post_id, external_id, author_id, contact_id, comment_created_at",
    )
    .eq("organization_id", ctx.organizationId)
    .eq("provider", SOCIAL_PROVIDER)
    .eq("external_id", commentId)
    .maybeSingle();

  if (error) {
    return { type: tipo, status: "failed", error: "internal_error", detail: { error_code: "internal_error" } };
  }
  if (!data) {
    return { type: tipo, status: "skipped", detail: { reason: "comentario_nao_encontrado" } };
  }

  const linha = linhaDoComentario(data);
  if (!linha) {
    return { type: tipo, status: "skipped", detail: { reason: "comentario_divergente" } };
  }

  // O evento e a linha precisam contar a MESMA história. `entity_id` é o
  // contato do evento (`instagram.comment` nasce com `entity_kind: contact`);
  // o contexto hidrata esse mesmo contato, e a linha guarda o dela.
  const contatoDoContextoObjeto = ctx.context.contact as
    | { id?: unknown; name?: unknown; display_name?: unknown }
    | undefined;
  const contatoDoContexto = contatoDoContextoObjeto?.id;
  const contatoDoEventoNaEntidade = texto(ctx.event.entity_id);
  const confere =
    linha.organization_id === ctx.organizationId &&
    linha.provider === SOCIAL_PROVIDER &&
    linha.platform === "instagram" &&
    linha.channel_session_id === sessionIdDoEvento &&
    linha.post_id === postIdDoEvento &&
    linha.contact_id === contatoDoEvento &&
    (contatoDoEventoNaEntidade === null || contatoDoEventoNaEntidade === linha.contact_id) &&
    (contatoDoContexto === undefined || contatoDoContexto === linha.contact_id);

  if (!confere) {
    return { type: tipo, status: "skipped", detail: { reason: "comentario_divergente" } };
  }

  // A primeira leitura do contato é a do motor, no início do evento. Se ela
  // falhou, o contexto NÃO tem a ficha — e uma segunda leitura do banco não
  // pode transformar "não sei quem é" em "pode mandar". Sem esta guarda, um
  // template com `{{nome}}` sairia como "Oi , ..." (a falha de leitura vira
  // texto vazio no render). O segundo read continua servindo para reler o
  // ESTADO (bloqueio, recusa, privacidade); a identidade para o texto tem de
  // existir desde o contexto.
  if (!contatoDoContextoObjeto || typeof contatoDoContextoObjeto.id !== "string") {
    return { type: tipo, status: "skipped", detail: { reason: "no_contact" } };
  }

  if (!linha.contact_id) {
    return { type: tipo, status: "skipped", detail: { reason: "no_contact" } };
  }

  // A anonimização troca o autor por `removido` e mantém a linha para a chave
  // de reentrega (migration 9679). A linha existir não é permissão para falar:
  // o comentário já não identifica mais ninguém.
  if (linha.author_id === "removido") {
    return { type: tipo, status: "skipped", detail: { reason: "comentario_autor_removido" } };
  }

  // ─── A FICHA ATUAL, não a do começo do evento ────────────────────────────
  // O motor hidrata o contato uma vez, no início, e TODAS as ações do evento
  // usam aquela cópia. Se uma ação anterior (ou outro atendente) bloquear,
  // recusar, anonimizar ou marcar como pessoal enquanto a regra roda, a DM não
  // pode sair com o retrato velho. A leitura é por id + organização (service
  // role bypassa RLS) e falha fechada.
  const { data: contatoAtual, error: erroContato } = await ctx.admin
    .from("contacts")
    .select(
      "id, name, display_name, is_blocked, is_anonymized, is_personal, phone_number, social_identity, consent",
    )
    .eq("organization_id", ctx.organizationId)
    .eq("id", linha.contact_id)
    .maybeSingle();

  if (erroContato) {
    return {
      type: tipo,
      status: "failed",
      error: "contato_indisponivel",
      detail: { reason: "contato_indisponivel" },
    };
  }
  if (!contatoAtual) {
    return { type: tipo, status: "skipped", detail: { reason: "no_contact" } };
  }

  // A guarda do contato SEM o telefone: um comentário no Instagram não traz
  // número, e exigir telefone aqui faria a ação nunca disparar. Bloqueio,
  // recusa, anonimização e contato pessoal continuam valendo — são a mesma
  // régua das ações que mandam mensagem, agora sobre a ficha ATUAL.
  const guarda = checarGuardasDoContatoSemTelefone(
    contatoAtual as Parameters<typeof checarGuardasDoContatoSemTelefone>[0],
  );
  if (!guarda.ok) {
    return { type: tipo, status: "skipped", detail: { reason: guarda.reason } };
  }

  if (linha.comment_created_at) {
    const criadoEm = Date.parse(linha.comment_created_at);
    // Data ilegível não vira "expirado": quem decide é a Meta, no envio. A
    // janela local é o atalho barato para o caso comum de evento recuperado
    // dias depois.
    if (Number.isFinite(criadoEm) && Date.now() - criadoEm > JANELA_DA_RESPOSTA_MS) {
      return { type: tipo, status: "skipped", detail: { reason: "janela_de_7_dias_expirada" } };
    }
  }

  // ─── O MODO DE TESTE DO CANAL VALE PARA A DM TAMBÉM ──────────────────────
  // A DM não passa pelo envio de mensagem (é chamada direta ao provedor), então
  // a checagem de pré-go-live que o caminho de `messages` faz não acontecia
  // aqui. Reusar a mesma função é o que impede uma conta recém-conectada de
  // mandar DM para cliente real fora da lista de teste. A leitura falhou →
  // falha fechada: sem saber o modo, não fala.
  try {
    const acesso = await decidirPreGoLiveDoCanalViaSupabase(ctx.admin, {
      organizationId: ctx.organizationId,
      channelSessionId: linha.channel_session_id,
      contactPhoneNumber: guarda.contact.phone_number ?? "",
      contactSocialIdentity: guarda.contact.social_identity,
    });
    if (!acesso.permite) {
      return { type: tipo, status: "skipped", detail: { reason: acesso.motivo } };
    }
  } catch (erro) {
    // A leitura é a MESMA tabela que o provedor valida depois; preservar os
    // motivos existentes evita trocar "canal não encontrado" por um erro
    // genérico de pré-go-live. Em qualquer outro caso, falha fechada.
    const mensagem = erro instanceof Error ? erro.message : "";
    if (mensagem.includes("canal não encontrado")) {
      return { type: tipo, status: "skipped", detail: { reason: "canal_nao_encontrado" } };
    }
    return {
      type: tipo,
      status: "failed",
      error: "canal_indisponivel",
      detail: { reason: "canal_indisponivel" },
    };
  }

  const agora = await instanteDoEnvio(ctx.admin, ctx.organizationId, template);
  // O texto usa a ficha do CONTEXTO (que trouxe o nome no início) completada
  // pela ficha atual para os campos que o motor não hidratou. O estado já foi
  // validado acima; aqui só se garante que nome/display_name não fiquem vazios
  // por uma leitura parcial.
  const contatoAtualObj = contatoAtual as Record<string, unknown>;
  // `name` e `display_name` são CAMPOS DIFERENTES: o primeiro é o nome
  // registrado/editado no CRM, o segundo é o apelido do canal. O template
  // escolhe qual usar (`{{contact.display_name}}` é uma escolha explícita do
  // operador). Preservar os dois também mantém a regra central de "como se
  // chama" para as variáveis genéricas.
  const camposAtuais = Object.fromEntries(
    Object.entries(contatoAtualObj).filter(([, valor]) => valor !== undefined),
  );
  const contextoDoRender = {
    ...ctx.context,
    contact: {
      ...(contatoDoContextoObjeto as Record<string, unknown>),
      ...camposAtuais,
    },
  };
  const mensagem = renderTemplate(template, contextoDoRender, undefined, agora).trim();
  if (!mensagem) {
    return { type: tipo, status: "skipped", detail: { reason: "texto_da_resposta_vazio" } };
  }

  // ─── A ORGANIZAÇÃO PODE TER SIDO SUSPENSA NO MEIO DA FILA ───────────────
  // O dreno lê o estado da organização quando pega o lote; a fila pode levar
  // minutos e a suspensão pode acontecer entre o primeiro e o segundo evento.
  // O envio de mensagem comum recheca no ponto de saída; a DM fala direto com
  // o provedor, então precisa da MESMA pergunta aqui, por ação.
  try {
    await assertOrgOperante(ctx.admin, ctx.organizationId);
  } catch (erro) {
    if (erro instanceof OrgNaoOperanteError) {
      return { type: tipo, status: "skipped", detail: { reason: "org_parada" } };
    }
    return {
      type: tipo,
      status: "failed",
      error: "org_indisponivel",
      detail: { reason: "org_indisponivel" },
    };
  }

  let resultado: Awaited<ReturnType<typeof enviarRespostaPrivadaComentario>>;
  try {
    resultado = await enviarRespostaPrivadaComentario(ctx.admin, {
      organizationId: ctx.organizationId,
      channelSessionId: linha.channel_session_id,
      postId: linha.post_id,
      commentId: linha.external_id,
      message: mensagem,
    });
  } catch {
    return { type: tipo, status: "failed", error: "internal_error", detail: { error_code: "internal_error" } };
  }

  if (resultado.enviado) {
    return {
      type: tipo,
      status: "success",
      ...(resultado.messageId ? { detail: { message_id: resultado.messageId } } : {}),
    };
  }

  const status = statusDoMotivoDaRespostaPrivada(resultado.motivo);
  return status === "failed"
    ? {
        type: tipo,
        status: status,
        error: resultado.motivo,
        detail: {
          reason: resultado.motivo,
          ...(resultado.statusHttp !== null ? { upstream_status: resultado.statusHttp } : {}),
          ...(resultado.retryAfterSeconds !== null
            ? { retry_after_seconds: resultado.retryAfterSeconds }
            : {}),
        },
      }
    : {
        type: tipo,
        status: status,
        detail: {
          reason: resultado.motivo,
          ...(resultado.statusHttp !== null ? { upstream_status: resultado.statusHttp } : {}),
          ...(resultado.retryAfterSeconds !== null
            ? { retry_after_seconds: resultado.retryAfterSeconds }
            : {}),
        },
      };
}

registerAction({ type: "reply_private_comment", execute });
