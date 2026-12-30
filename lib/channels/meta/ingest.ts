/**
 * Ingestão de mensagem RECEBIDA pelo canal oficial — a metade que faltava.
 *
 * Sem ela o canal é um megafone: o cliente responde e nada chega, nenhum lead se
 * move, o agente não acorda, e a janela de 24h — que deriva de
 * `conversations.last_inbound_at` — nunca abre. O gate da Fase 4 vetaria para sempre
 * e o sistema só saberia falar por template.
 *
 * ─── Reusa as MESMAS operações canônicas do outro canal ─────────────────────
 * `fn_upsert_wa_contact` / `fn_upsert_wa_conversation` / `fn_mark_conversation_message`
 * já resolvem contato e conversa de forma atômica, e são agnósticas de provider. O
 * que muda aqui é só o mapeamento do payload — escrever uma segunda resolução de
 * contato seria criar a divergência que a migration 0027 (wa_identity canônica)
 * eliminou.
 *
 * ─── Duas armadilhas medidas contra a WABA real ─────────────────────────────
 * 1. **O `wa_id` pode vir sem o nono dígito** (`553198966398` para quem recebemos
 *    como `5531998966398`). A resolução do contato passa por `phoneLookupVariants`,
 *    senão a mesma pessoa vira dois cadastros e a conversa parte ao meio.
 * 2. **A Meta re-entrega tudo que não recebe 2xx.** A idempotência por
 *    `unique (organization_id, external_id)` não é higiene, é obrigatória: sem ela a
 *    mesma mensagem aparece N vezes no inbox depois de qualquer instabilidade.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import {
  pausarIaPorAtendimentoManual,
  type FalhaDaPausa,
  type MotivoDaPausaNaoGravada,
} from "@/lib/escalacao/atendimento-manual";
import { estamparAtribuicaoDoContato, metadataDoAnuncio } from "@/lib/leads/atribuicao-de-anuncio";
import { ancoraCtwaDaMensagem } from "@/lib/leads/prova-meta-lead-submitted";
import {
  ehNumeroInternoDeAviso,
  registrarMensagemIgnorada,
} from "@/lib/escalacao/numero-interno-de-aviso";
import { consumirRespostaDoSuporteNoWhatsApp } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { logger } from "@/lib/logger";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { extrairAtribuicaoMeta } from "../atribuicao-de-anuncio-oficial";
import { aplicarEfeitosPosEntrada, aplicarOptOutPendente } from "../pos-entrada";
import { encontrarContatoPorTelefone, encontrarContatoPorTelefoneComAnonimizacao } from "../contato-por-telefone";
import { marcarConversaComMensagem } from "../marcar-conversa";
import { gravarReacaoDeMensagem, type DesfechoDaReacao } from "../reacao";
import { lerReacaoAbreTurno, reacaoQualificaContraAlvo } from "@/lib/agent-engine/agent/reacao-abre-turno";
import { opcaoDoAgenteDaConversaCom, type AgenteComVersao } from "@/lib/escalacao/retomada-ao-devolver";
import { canonicalPhoneBR, phoneLookupVariants } from "../phone-variants";
import type { ChannelTenantScope } from "../types";
import { nomeDeArquivoLimpo } from "@/lib/messaging/media/nome-de-arquivo";
import { previaDaMensagem } from "@/lib/messaging/previa-da-mensagem";
import { ehFalhaTransitoria, type ErroDoBanco } from "@/lib/waha/falha-transitoria";
import type {
  AppContactSyncEvent,
  InboundMessageEvent,
  OutboundEchoEvent,
  ReactionEvent,
} from "./webhook";
import { concluirEfeitos, marcaDosEfeitos, reivindicarEfeitos } from "./efeitos-da-entrada";
import { MOTIVO_CONTATO_ANONIMIZADO, MOTIVO_TITULAR_APAGADO, type ApagadosNoLote } from "./titular-apagado";

type Admin = SupabaseClient;

export type IngestOutcome =
  | {
      status: "ingested";
      messageId: string;
      conversationId: string;
      /**
       * A mensagem ENTROU, mas a pausa da IA não foi garantida (#534): o motivo
       * é nomeado e a falha foi para o audit. Quem lê o desfecho não pode
       * tratá-lo como "IA pausada".
       */
      pausaDaIANaoGravada?: MotivoDaPausaNaoGravada;
      /**
       * Só da recebida (#6301). `concluidos` = esta chamada rodou os efeitos até o
       * fim; `de_outro` = outro processo reivindicou os efeitos antes (o
       * reprocessamento pegou a linha com esta entrega ainda viva).
       */
      efeitos?: "concluidos" | "de_outro";
    }
  | {
      status: "duplicate";
      /**
       * Só no reprocessamento (`retomada`, #6301): o que a repetição fez com a
       * mensagem que já estava gravada. Ausente = nada a retomar.
       */
      retomada?: "efeitos_rodados" | "so_o_seguro";
    }
  | { status: "no_session" }
  /**
   * Recusa DELIBERADA, e por isso um status próprio.
   *
   * `duplicate` diria "já ingerimos esta" e `failed` diria "tentamos e não deu"
   * — as duas são mentiras sobre o que aconteceu, e as duas mandam quem lê o log
   * procurar no lugar errado. Hoje o único motivo é `numero_interno_de_aviso`:
   * a mensagem veio do número que a própria equipe usa para receber os avisos de
   * atendimento, e por desenho nada que venha dele vira contato, conversa ou
   * despacho do agente. O `reason` existe para o próximo motivo não precisar de
   * um status novo.
   *
   * O chamador (a rota do webhook) só ramifica em `failed`/`no_session`, então
   * este valor entra sem mexer em decisão nenhuma lá.
   */
  | { status: "ignored"; reason: string }
  /**
   * Contato do ENDEREÇO do app gravado no CRM (coexistência, `smb_app_state_sync`).
   *
   * Status próprio porque não há mensagem nem conversa para reportar: o que
   * aconteceu foi uma escrita em `contacts`, e dizer `ingested` aqui seria dizer
   * que entrou coisa na caixa de entrada. `contactId` é o da linha gravada.
   */
  | { status: "synced"; contactId: string }
  /**
   * `transitoria` diz à rota se vale pedir a reentrega: "o banco não respondeu
   * agora" (503, a Meta manda de novo) é o oposto de "este dado nunca vai
   * entrar" (200, e o corpo fica arquivado). A régua é a do canal por QR —
   * `lib/waha/falha-transitoria.ts`, que na dúvida diz transitória.
   */
  | { status: "failed"; reason: string; transitoria: boolean };

/** Sem `erro` e sem id é corrida perdida nas funções de upsert (a dona sumiu no meio): repetir resolve. */
function falhou(etapa: string, erro: ErroDoBanco | null): IngestOutcome {
  return {
    status: "failed",
    reason: `${etapa}: ${erro?.message ?? "sem resposta"}`,
    transitoria: ehFalhaTransitoria(erro ?? {}),
  };
}

/** A leitura da sessão LANÇA, com o erro do banco em `cause` (`sessionByPhoneNumberId`); aqui vira desfecho. */
function falhouNaSessao(err: unknown): IngestOutcome {
  return {
    status: "failed",
    reason: err instanceof Error ? err.message : "sessao_do_numero",
    transitoria: ehFalhaTransitoria((err instanceof Error ? (err.cause as ErroDoBanco) : null) ?? {}),
  };
}

/**
 * Sessão dona do número que RECEBEU, **dentro da organização do token**.
 *
 * O cabeçalho anterior já dizia "nunca confiamos no corpo para escolher
 * organização" — e a consulta fazia exatamente isso: `phoneNumberId` sai do
 * corpo do webhook e era o ÚNICO filtro. Duas organizações com o mesmo número
 * (configuração legítima: agência, migração entre organizações) faziam
 * `maybeSingle()` casar duas linhas, devolver `data: null` com `PGRST116` — e,
 * com o `error` descartado, a mensagem que acabou de chegar era descartada para
 * as DUAS, com a rota respondendo 200 (issue #236).
 *
 * A organização vem de `dono`, resolvido pela rota a partir do TOKEN DO PATH
 * (`metaSessionByWebhookToken`) — a mesma fonte confiável que já decide onde o
 * status de template e o status de mensagem são gravados nesse handler. O
 * número continua no filtro porque uma organização pode ter mais de um número
 * oficial, e é ele que diz QUAL sessão recebeu.
 *
 * Sessão ARQUIVADA não é dona de nada: o usuário excluiu o canal. Sem este
 * filtro, o desfecho `no_session` (que o chamador loga e devolve no corpo) vira
 * uma mensagem gravada num canal que já não existe para o operador.
 *
 * **LANÇA quando a consulta falha**, para o chamador gravar `failed` com o
 * motivo em vez de `no_session`. "Não achei" e "não consegui perguntar" pedem
 * ações diferentes do operador, e colapsá-los foi metade do defeito.
 */
async function sessionByPhoneNumberId(
  admin: Admin,
  organizationId: string,
  phoneNumberId: string,
) {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, organization_id")
      .eq("organization_id", organizationId)
      .eq("meta_phone_number_id", phoneNumberId);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) {
    throw new Error(
      `sessao_do_numero: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim(),
      { cause: error },
    );
  }
  return data;
}

/**
 * Contato já existente sob QUALQUER variante do número. Só depois de não achar é que
 * deixamos o upsert criar — assim o cadastro nasce uma vez só.
 */
/**
 * Delega para `encontrarContatoPorTelefone`, que decide QUAL grafia vence.
 *
 * Era uma cópia local com `.in(variantes).limit(1)` — sem `order by`, e sem o
 * filtro de contato fundido. Três funções idênticas viviam assim no repo; a
 * regra agora mora num lugar só.
 */
async function findContactByVariants(
  admin: Admin,
  orgId: string,
  waId: string,
): Promise<{ id: string; phone_number: string } | null> {
  return encontrarContatoPorTelefone(admin as never, orgId, waId);
}

/**
 * O corpo que a MESMA mensagem grava — é o que o INSERT destas duas funções
 * escreve em `messages.body`. A prévia lê o mesmo valor, para a igualdade de
 * prévia das rotas de ocultar/apagar (`app/api/v1/messages/[id]/hide/route.ts` e
 * `app/api/v1/messages/[id]/route.ts`, que remontam a prévia com
 * `previaDaMensagem(message.body, message.type)` e comparam com a coluna) fechar.
 */
function corpoDaPrevia(e: InboundMessageEvent | OutboundEchoEvent): string | null {
  return e.type === "contact" ? (e.sharedContact?.name ?? e.text) : e.text;
}

/**
 * Prévia curta para a lista de conversas, pela MESMA régua dos outros canais —
 * `previaDaMensagem` (`lib/messaging/previa-da-mensagem.ts`): texto e legenda até
 * 280, o nome do tipo em português (`ROTULO_DO_TIPO`) para mídia SEM legenda, e
 * o cartão vira `Contato: <nome>`.
 *
 * A régua local que vivia aqui ("📷 Imagem", "🎵 Áudio") fazia a lista misturar
 * vocabulários entre canais e — pior — gravava uma prévia que as rotas de
 * ocultar/apagar não reconheciam: elas reconstroem a prévia com
 * `previaDaMensagem`, então a igualdade nunca fechava — para mídia com ou sem
 * legenda, texto acima de 120 caracteres e cartão de contato.
 */
function previewOf(e: InboundMessageEvent): string {
  return previaDaMensagem(corpoDaPrevia(e), e.type);
}

async function resolverMensagemCitada(
  admin: Admin,
  organizationId: string,
  conversationId: string,
  quotedExternalId: string | null | undefined,
): Promise<string | null> {
  const externalId = quotedExternalId?.trim();
  if (!externalId) return null;
  const avisar = (detail: string) =>
    logger.warn("[meta.ingest] não consegui ler a mensagem citada", {
      organization_id: organizationId,
      conversation_id: conversationId,
      detail,
    });
  try {
    const { data, error } = await admin
      .from("messages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("conversation_id", conversationId)
      .eq("external_id", externalId)
      .maybeSingle();
    if (error) {
      avisar(error.message);
      return null;
    }
    return (data as { id: string } | null)?.id ?? null;
  } catch (err) {
    avisar(err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function ingestMetaInbound(
  admin: Admin,
  e: InboundMessageEvent,
  dono: ChannelTenantScope & {
    /**
     * A sessão JÁ resolvida pelo token do webhook, por quem chama. É o caminho
     * do canal parceiro que espelha a Cloud API (Datafy): ele entra pela rota
     * genérica, e a coluna do número oficial é NULL para ele — buscar por ela
     * nunca acharia a sessão. Quem passa isto já conferiu que o número é dela.
     */
    channelSessionId?: string;
  },
  /**
   * `retomada`: quem chama é o reprocessamento do arquivo (#6301), e o `23505`
   * pode ser uma entrega que caiu depois do INSERT. A entrega ao vivo não passa
   * isto: lá o `23505` é reentrega, e a primeira pode estar viva e lenta.
   * `vencida`: a entrega passou da janela do reprocessamento; nada acorda o
   * agente horas depois, só o que é seguro repetir. Quem passa `vencida` só
   * chama para mensagem que já está gravada.
   */
  opcoes: {
    retomada?: "na_janela" | "vencida";
    /**
     * A entrega está no arquivo e o `webhook-replay` a retoma se ela não fechar
     * (a rota da Meta, com `arquivarEntregaAceita` bem-sucedido). Só com isso a
     * falha da marca pode pedir a reentrega: sem retomada (Datafy, ou arquivo
     * recusado), ninguém viria rodar os efeitos depois.
     */
    retomadaDisponivel?: boolean;
  } = {},
): Promise<IngestOutcome> {
  let sessao: { id: string; organization_id: string } | null;
  if (dono.channelSessionId) {
    sessao = { id: dono.channelSessionId, organization_id: dono.organizationId };
  } else {
    try {
      sessao = await sessionByPhoneNumberId(admin, dono.organizationId, e.phoneNumberId);
    } catch (err) {
      // Falhar FECHADO na ação (nada é gravado) e ABERTO na informação: o motivo
      // sobe como `failed` e o chamador o escreve no log e no corpo.
      return falhouNaSessao(err);
    }
  }
  // Sem sessão: a mensagem é de um número que não administramos. Devolver 200 (o
  // chamador faz isso) evita a Meta re-entregar em loop algo que nunca vamos aceitar.
  if (!sessao) return { status: "no_session" };

  const orgId = sessao.organization_id;

  // ── O NÚMERO INTERNO DE AVISOS NÃO VIRA ATENDIMENTO ─────────────────────
  //
  // Antes do upsert do contato, que é o que importa: é o nascimento da conversa
  // que dispara o pedido de rodízio pelo banco. O identificador aqui chega só em
  // dígitos (`wa_id`), e o `+` é o que a comparação por variantes do nono dígito
  // espera — quem casa é a mesma regra dos outros dois ingestores.
  if (
    await consumirRespostaDoSuporteNoWhatsApp(admin, {
      organizationId: orgId,
      channelSessionId: sessao.id,
      identidade: {
        kind: "phone",
        phone: `+${e.from.replace(/\D/g, "")}`,
        lid: null,
      },
      direction: "inbound",
      texto: e.text,
      externalId: e.externalId,
    })
  ) {
    return { status: "ignored", reason: "numero_interno_de_aviso" };
  }

  const existente = await findContactByVariants(admin, orgId, e.from);
  // Celular BR grava COM o nono. A busca acima já reencontra a grafia sem o 9;
  // a RPC promove o cadastro antigo quando ainda está nos 12 dígitos.
  const phone = existente?.phone_number
    ? canonicalPhoneBR(existente.phone_number)
    : canonicalPhoneBR(`+${e.from.replace(/\D/g, "")}`);

  const { data: contactId, error: erroContato } = await admin.rpc(
    "fn_upsert_wa_contact" as never,
    {
      p_org: orgId,
      p_kind: "phone",
      p_phone: phone,
      p_lid: null,
      p_chat_id: e.from,
      p_notify: e.profileName,
    } as never,
  );
  if (erroContato || !contactId) {
    return falhou("contato", erroContato);
  }

  // Clique em anúncio: o `referral` vem na própria mensagem e só nela. Estampar
  // AQUI, antes de `aplicarEfeitosPosEntrada`, porque é lá que o lead nasce. A
  // guarda de primeiro toque fica no banco, então a re-entrega não reescreve.
  const atribuicao = extrairAtribuicaoMeta(e.referral);
  if (atribuicao) await estamparAtribuicaoDoContato(admin, orgId, contactId as string, atribuicao);

  const { data: conversationId, error: erroConversa } = await admin.rpc(
    "fn_upsert_wa_conversation" as never,
    { p_org: orgId, p_contact: contactId as string, p_session: sessao.id } as never,
  );
  if (erroConversa || !conversationId) {
    return falhou("conversa", erroConversa);
  }

  const nomeDoArquivo = nomeDeArquivoLimpo(e.media?.filename);
  const citadaId = await resolverMensagemCitada(
    admin,
    orgId,
    conversationId as string,
    e.quotedExternalId,
  );
  const { data: inserida, error: erroInsert } = await admin
    .from("messages")
    .insert({
      organization_id: orgId,
      conversation_id: conversationId as string,
      // NOT NULL na tabela. Esquecê-lo fez o insert falhar e — porque a rota
      // descartava o resultado — a falha virou "recebido: 1" com nada gravado.
      channel_session_id: sessao.id,
      contact_id: contactId as string,
      direction: "inbound",
      status: "delivered",
      // A Meta manda `contacts` (plural); o CHECK do banco espera `contact`.
      type: e.type === "text" ? "text" : e.type,
      body: e.type === "contact" ? (e.sharedContact?.name ?? e.text) : e.text,
      external_id: e.externalId,
      ...(citadaId ? { reply_to_message_id: citadaId } : {}),
      // O webhook oficial entrega o media_id, não um arquivo que o browser
      // consiga abrir. Mantemos um ponteiro opaco para o adapter resolver pela
      // Graph API; sem ele a bolha nem é renderizada e o worker pula a mídia.
      media_url: e.media ? `meta-media:${e.media.id}` : null,
      media_mime: e.media?.mime ?? null,
      sent_at: e.sentAt.toISOString(),
      metadata: {
        ...ancoraCtwaDaMensagem(atribuicao),
        ...(e.media ? { meta_media_id: e.media.id, voice: e.media.voice } : {}),
        // Nome original do anexo (#2613) — o cartão do Inbox lê esta chave.
        // Só quando há nome (a Cloud API manda `filename` só em `document`):
        // chave vazia não nasce, e o INSERT é o único caminho que escreve
        // `metadata` aqui, então nada já gravado é sobrescrito.
        ...(nomeDoArquivo ? { media_filename: nomeDoArquivo } : {}),
        ...(e.sharedContact ? { shared_contact: e.sharedContact } : {}),
        // Tipo da Meta fora do vocabulário do banco: a linha entra como `text`
        // e o tipo cru fica aqui (#4580). Só nesse caso — tipo conhecido não
        // ganha a chave.
        ...(e.rawType ? { raw_type: e.rawType } : {}),
        // O anúncio DESTA mensagem, não só o primeiro do contato: é o que mostra
        // na conversa que a pessoa voltou por outro anúncio. Ver `metadataDoAnuncio`.
        ...metadataDoAnuncio(atribuicao),
      },
    })
    .select("id")
    .maybeSingle();

  // 23505 = a mesma `external_id` já entrou. Ao vivo não é erro: é a Meta
  // re-entregando. No reprocessamento pode ser a entrega que caiu depois do
  // INSERT, e quem decide o que falta é a marca dos efeitos (#6301).
  if (erroInsert) {
    if (erroInsert.code === "23505") {
      return opcoes.retomada ? retomarEntrada(admin, orgId, sessao.id, e, opcoes.retomada) : { status: "duplicate" };
    }
    return falhou("mensagem", erroInsert);
  }

  const messageId = (inserida as { id: string } | null)?.id ?? "";
  // A reivindicação dos efeitos vem logo depois do INSERT (#6301).
  //   - sem a tabela (migration 9731 não aplicada): os efeitos rodam como antes;
  //   - outra falha do banco, COM retomada: `failed` transitória. A rota pede a
  //     reentrega, a reentrega vira `duplicate`, e o replay acha a mensagem sem
  //     marca e roda tudo UMA vez, uns minutos depois. Rodar agora sem a marca
  //     deixaria a retomada repetir os efeitos se o processo caísse no meio;
  //   - outra falha do banco, SEM retomada: os efeitos rodam como antes. Sem
  //     ninguém para retomar, ninguém repete, e pedir a reentrega só faria a
  //     reentrega virar `duplicate` e a mensagem ficar sem efeito nenhum.
  const temRetomada = Boolean(opcoes.retomada) || opcoes.retomadaDisponivel === true;
  let semMarca = !messageId;
  if (messageId) {
    let reivindicacao: Awaited<ReturnType<typeof reivindicarEfeitos>>;
    try {
      reivindicacao = await reivindicarEfeitos(admin, orgId, messageId);
    } catch (err) {
      if (temRetomada) {
        return {
          status: "failed",
          reason: `marca_dos_efeitos: ${err instanceof Error ? err.message : "sem resposta"}`,
          transitoria: true,
        };
      }
      logger.warn("[meta.ingest] marca dos efeitos não gravada, sem retomada: os efeitos rodam como antes", {
        organization_id: orgId,
        message_id: messageId,
        detail: err instanceof Error ? err.message.slice(0, 160) : "sem resposta",
      });
      reivindicacao = "sem_tabela";
    }
    if (reivindicacao === "de_outro") {
      return { status: "ingested", messageId, conversationId: conversationId as string, efeitos: "de_outro" };
    }
    if (reivindicacao === "sem_tabela") semMarca = true;
  }

  await rodarEfeitosDaEntrada(admin, {
    orgId,
    sessaoId: sessao.id,
    contactId: contactId as string,
    conversationId: conversationId as string,
    messageId,
    e,
  });
  // Sem marca, ou com o fim não gravado: os efeitos rodaram até aqui do mesmo
  // jeito, e a entrega fecha o arquivo. Retomar depois repetiria tudo.
  if (!semMarca) await concluirEfeitos(admin, orgId, messageId);

  return {
    status: "ingested",
    messageId,
    conversationId: conversationId as string,
    efeitos: "concluidos",
  };
}

/**
 * A recebida que já estava gravada, no reprocessamento (#6301). Decide pela marca
 * dos efeitos (`./efeitos-da-entrada.ts`):
 *
 *   - sem marca (e dentro da janela): ninguém começou. Reivindica e roda tudo,
 *     como a primeira entrega faria;
 *   - marca sem fim, ou a entrega vencida: só o que aguenta repetir. O pedido de
 *     sair (`aplicarOptOutPendente`, que não audita quem já está bloqueado) e o
 *     carimbo, só se a conversa ainda não chegou à hora desta mensagem. Quem
 *     chama avisa a equipe (`so_o_seguro`);
 *   - marca com fim: nada.
 *
 * Lança se uma leitura ou o opt-out falharem: a linha do arquivo continua
 * pendente para a rodada seguinte.
 */
async function retomarEntrada(
  admin: Admin,
  orgId: string,
  sessaoId: string,
  e: InboundMessageEvent,
  modo: "na_janela" | "vencida",
): Promise<IngestOutcome> {
  const { data, error } = await admin
    .from("messages")
    .select("id, conversation_id, contact_id, direction, sent_at")
    .eq("organization_id", orgId)
    .eq("external_id", e.externalId)
    .maybeSingle();
  if (error) return falhou("retomada", error);
  const gravada = data as {
    id: string;
    conversation_id: string;
    contact_id: string;
    direction: string;
    sent_at: string;
  } | null;
  if (!gravada || gravada.direction !== "inbound") return { status: "duplicate" };

  let marca: Awaited<ReturnType<typeof marcaDosEfeitos>>;
  try {
    marca = await marcaDosEfeitos(admin, orgId, gravada.id);
  } catch (err) {
    return { status: "failed", reason: `retomada: ${(err as Error).message}`, transitoria: true };
  }
  if (marca === "concluida") return { status: "duplicate" };

  if (marca === "nenhuma" && modo === "na_janela") {
    let reivindicacao: Awaited<ReturnType<typeof reivindicarEfeitos>>;
    try {
      reivindicacao = await reivindicarEfeitos(admin, orgId, gravada.id);
    } catch (err) {
      return { status: "failed", reason: `retomada: ${(err as Error).message}`, transitoria: true };
    }
    if (reivindicacao !== "minha") return { status: "duplicate" };
    await rodarEfeitosDaEntrada(admin, {
      orgId,
      sessaoId,
      contactId: gravada.contact_id,
      conversationId: gravada.conversation_id,
      messageId: gravada.id,
      e,
    });
    await concluirEfeitos(admin, orgId, gravada.id);
    return { status: "duplicate", retomada: "efeitos_rodados" };
  }

  try {
    await aplicarOptOutPendente(admin, {
      organizationId: orgId,
      contactId: gravada.contact_id,
      conversationId: gravada.conversation_id,
      texto: e.text ?? null,
      requestId: `retomada:${gravada.id}`,
      origem: "meta_webhook_retomada",
    });
  } catch (err) {
    return { status: "failed", reason: `retomada: ${(err as Error).message}`, transitoria: true };
  }
  await carimbarSeAtrasada(admin, orgId, gravada.conversation_id, e, gravada.sent_at);
  return { status: "duplicate", retomada: "so_o_seguro" };
}

/**
 * O carimbo só anda para a FRENTE: soma a não lida e move a janela de 24 h, e a
 * conversa que já chegou à hora desta mensagem (outra mensagem carimbou depois)
 * não volta para trás. Mesma régua da retomada do outro canal.
 */
async function carimbarSeAtrasada(
  admin: Admin,
  orgId: string,
  conversationId: string,
  e: InboundMessageEvent,
  sentAt: string,
): Promise<void> {
  const { data, error } = await admin
    .from("conversations")
    .select("last_inbound_at")
    .eq("organization_id", orgId)
    .eq("id", conversationId)
    .maybeSingle();
  if (error) return;
  const carimbo = (data as { last_inbound_at: string | null } | null)?.last_inbound_at ?? null;
  if (carimbo !== null && Date.parse(carimbo) >= Date.parse(sentAt)) return;
  await marcarConversaComMensagem(admin, {
    organizationId: orgId,
    conversationId,
    direction: "inbound",
    preview: previewOf(e),
    at: sentAt,
    canal: "meta",
  });
}

interface ContextoDosEfeitos {
  orgId: string;
  sessaoId: string;
  contactId: string;
  conversationId: string;
  messageId: string;
  e: InboundMessageEvent;
}

/** O que vem depois do INSERT da recebida: carimbo, mídia e os efeitos de negócio. */
async function rodarEfeitosDaEntrada(admin: Admin, c: ContextoDosEfeitos): Promise<void> {
  const { orgId, conversationId, messageId, e } = c;
  // Carimba a conversa — é ISTO que move `last_message_at`, `last_inbound_at` e
  // abre a janela de 24h. Falha aqui não derruba a ingestão (a mensagem já
  // entrou), mas a prévia, a ordenação da Inbox e a janela ficariam paradas.
  //
  // ⚠️ O RETORNO ERA IGNORADO, e o comentário que estava aqui afirmava o
  // contrário — "o erro sobe como `failed` parcial no log do chamador em vez de
  // sumir". Sumia: era um `await` sem destino para o `{ error }`. O canal
  // oficial era o pior dos três justamente onde a falha dói mais, porque é ele
  // que tem janela de 24h — e conversa sem carimbo é janela que ninguém vê
  // fechar. Quem decide o que fazer com a falha agora é uma função só.
  await marcarConversaComMensagem(admin, {
    organizationId: orgId,
    conversationId: conversationId,
    direction: "inbound",
    preview: previewOf(e),
    at: e.sentAt.toISOString(),
    canal: "meta",
  });

  if (e.media && messageId) {
    const { error: erroPersistencia } = await admin.rpc("emit_event" as never, {
      p_event_type: "media.persist_requested",
      p_entity_kind: "message",
      p_entity_id: messageId,
      p_payload: { message_id: messageId, conversation_id: conversationId },
      p_metadata: { source: "meta_webhook" },
      p_organization_id: orgId,
    } as never);
    if (erroPersistencia) {
      console.error(
        "[meta.ingest] emit media.persist_requested failed",
        erroPersistencia.message,
      );
    }
  }
  await aplicarEfeitosPosEntrada(admin, {
    organizationId: orgId,
    contactId: c.contactId,
    conversationId: conversationId,
    messageId: messageId || null,
    channelSessionId: c.sessaoId,
    texto: e.text ?? null,
    nomeDoContato: e.profileName ?? null,
    origem: "meta_webhook",
  });

}


/** Prévia do eco: a MESMA régua da recebida (`previaDaMensagem`), com a legenda no lugar do texto. */
function previewOfEcho(e: OutboundEchoEvent): string {
  return previaDaMensagem(corpoDaPrevia(e), e.type);
}

/**
 * Mensagem que a EMPRESA mandou pelo app WhatsApp Business (coexistência).
 *
 * É o `fromMe` do canal por QR (`handleOutboundFromUserPhone` em
 * `lib/waha/ingest.ts`) no canal oficial, e segue as mesmas decisões:
 *
 * - **Contato = destinatário (`to`).** O nome NÃO vem do eco — o eco não traz o
 *   perfil do cliente, e o `coalesce` do `fn_upsert_wa_contact` congelaria
 *   qualquer nome errado.
 * - **Gravada como saída `external_device`**, para a conversa ficar inteira na
 *   tela e nos relatórios que já separam "respondido por humano fora do CRM".
 * - **A IA para nesta conversa** (`pausarIaPorAtendimentoManual`): uma pessoa
 *   respondeu pelo celular, e o agente não pode responder por cima.
 *
 * Diferente do QR, aqui NÃO existe o eco do nosso próprio envio: a Meta só
 * entrega em `smb_message_echoes` o que saiu PELO APP. Mesmo assim, se o
 * `wamid` já existir (23505), a função sai ANTES de pausar a IA — calar o
 * agente é a decisão estrita, e na dúvida ela não acontece.
 */
export async function ingestMetaEcho(
  admin: Admin,
  e: OutboundEchoEvent,
  dono: ChannelTenantScope & {
    /** Ver `ingestMetaInbound`: sessão já resolvida pelo token (canal parceiro). */
    channelSessionId?: string;
  },
): Promise<IngestOutcome> {
  let sessao: { id: string; organization_id: string } | null;
  if (dono.channelSessionId) {
    sessao = { id: dono.channelSessionId, organization_id: dono.organizationId };
  } else {
    try {
      sessao = await sessionByPhoneNumberId(admin, dono.organizationId, e.phoneNumberId);
    } catch (err) {
      return falhouNaSessao(err);
    }
  }
  if (!sessao) return { status: "no_session" };

  const orgId = sessao.organization_id;
  const telefone = `+${e.to.replace(/\D/g, "")}`;

  // O número interno de avisos não vira conversa — mesma guarda da recebida.
  if (await ehNumeroInternoDeAviso(admin, orgId, { kind: "phone", phone: telefone, lid: null })) {
    await registrarMensagemIgnorada(admin, orgId, { direction: "outbound", sessionId: sessao.id });
    return { status: "ignored", reason: "numero_interno_de_aviso" };
  }

  const existente = await findContactByVariants(admin, orgId, e.to);
  const phone = existente?.phone_number
    ? canonicalPhoneBR(existente.phone_number)
    : canonicalPhoneBR(telefone);

  const { data: contactId, error: erroContato } = await admin.rpc(
    "fn_upsert_wa_contact" as never,
    {
      p_org: orgId,
      p_kind: "phone",
      p_phone: phone,
      p_lid: null,
      p_chat_id: e.to,
      p_notify: null,
    } as never,
  );
  if (erroContato || !contactId) {
    return falhou("contato", erroContato);
  }

  const { data: conversationId, error: erroConversa } = await admin.rpc(
    "fn_upsert_wa_conversation" as never,
    { p_org: orgId, p_contact: contactId as string, p_session: sessao.id } as never,
  );
  if (erroConversa || !conversationId) {
    return falhou("conversa", erroConversa);
  }

  const nomeDoArquivo = nomeDeArquivoLimpo(e.media?.filename);
  const citadaId = await resolverMensagemCitada(
    admin,
    orgId,
    conversationId as string,
    e.quotedExternalId,
  );
  const { data: inserida, error: erroInsert } = await admin
    .from("messages")
    .insert({
      organization_id: orgId,
      conversation_id: conversationId as string,
      channel_session_id: sessao.id,
      contact_id: contactId as string,
      direction: "outbound",
      status: "sent",
      sent_via: "external_device",
      type: e.type === "text" ? "text" : e.type,
      body: e.type === "contact" ? (e.sharedContact?.name ?? e.text) : e.text,
      external_id: e.externalId,
      ...(citadaId ? { reply_to_message_id: citadaId } : {}),
      media_url: e.media ? `meta-media:${e.media.id}` : null,
      media_mime: e.media?.mime ?? null,
      sent_at: e.sentAt.toISOString(),
      metadata: {
        from_business_app: true,
        ...(e.media ? { meta_media_id: e.media.id, voice: e.media.voice } : {}),
        // Mesma regra da recebida (#2613): nome só quando há nome.
        ...(nomeDoArquivo ? { media_filename: nomeDoArquivo } : {}),
        ...(e.sharedContact ? { shared_contact: e.sharedContact } : {}),
        // Mesma regra da recebida (#4580): o tipo cru, só quando caiu em `text`.
        ...(e.rawType ? { raw_type: e.rawType } : {}),
      },
    })
    .select("id")
    .maybeSingle();

  if (erroInsert) {
    if (erroInsert.code === "23505") return { status: "duplicate" };
    return falhou("mensagem", erroInsert);
  }

  await marcarConversaComMensagem(admin, {
    organizationId: orgId,
    conversationId: conversationId as string,
    direction: "outbound",
    preview: previewOfEcho(e),
    at: e.sentAt.toISOString(),
    canal: "meta",
  });

  const messageId = (inserida as { id: string } | null)?.id ?? "";
  if (e.media && messageId) {
    const { error: erroPersistencia } = await admin.rpc("emit_event" as never, {
      p_event_type: "media.persist_requested",
      p_entity_kind: "message",
      p_entity_id: messageId,
      p_payload: { message_id: messageId, conversation_id: conversationId as string },
      p_metadata: { source: "meta_webhook_echo" },
      p_organization_id: orgId,
    } as never);
    if (erroPersistencia) {
      logger.warn("[meta.ingest] eco: emit media.persist_requested falhou", {
        organization_id: orgId,
        erro: erroPersistencia.message,
      });
    }
  }

  let pausaDaIANaoGravada: MotivoDaPausaNaoGravada | undefined;
  // #534: sem `avisar`, a falha da pausa viraria um `false` que ninguém lê.
  await pausarIaPorAtendimentoManual(admin, {
    organizationId: orgId,
    conversationId: conversationId as string,
    canal: "meta",
    avisar: (falha) => {
      pausaDaIANaoGravada = falha.motivo;
      return avisarPausaNaoGravada(falha);
    },
  });

  await audit({
    action: "message.sent",
    organizationId: orgId,
    resourceType: "message",
    // Mesma forma do `message.sent` do canal por QR: o id vai no metadata.
    metadata: {
      message_id: messageId || null,
      conversation_id: conversationId as string,
      type: e.type,
      external_id: e.externalId,
      from_business_app: true,
    },
  });

  return {
    status: "ingested",
    messageId,
    conversationId: conversationId as string,
    ...(pausaDaIANaoGravada ? { pausaDaIANaoGravada } : {}),
  };
}

/** Aviso durável de que a pausa da IA não foi garantida (#534). */
function avisarPausaNaoGravada(falha: FalhaDaPausa): Promise<void> {
  return audit({
    action: "ai.pausa_nao_gravada",
    organizationId: falha.organizationId,
    resourceType: "conversation",
    resourceId: falha.conversationId,
    metadata: {
      canal: falha.canal ?? "meta",
      motivo: falha.motivo,
      detalhe: falha.detalhe ?? null,
    },
  });
}

/**
 * Contato que a empresa criou ou renomeou no ENDEREÇO do app WhatsApp Business
 * (coexistência), entregue pela Meta no campo `smb_app_state_sync`.
 *
 * O que FAZ: garante que o contato exista no CRM, pela mesma resolução da
 * recebida e do eco — `findContactByVariants` (variantes do número, senão a
 * mesma pessoa vira dois cadastros) e `fn_upsert_wa_contact` — e guarda **o
 * nome que a equipe usa no celular** em `address_book_name`, o campo que SÓ A
 * EQUIPE vê.
 *
 * O nome NÃO vai mais para `display_name` (era o `p_notify` do upsert): é o
 * rótulo que alguém da empresa escreveu no celular, e `display_name` entra no
 * `{{nome}}` das campanhas — o apelido interno chegaria ao cliente. Mesma regra
 * da varredura `contact-names` (decisão do mantenedor no PR #2439). Aqui o app
 * é a fonte viva da agenda, então o nome novo SOBRESCREVE o anterior: renomear
 * no celular renomeia no CRM.
 *
 * O que NÃO faz, de propósito:
 *
 * - **não cria conversa nem mensagem**: não houve troca de mensagens, então nada
 *   muda na caixa de entrada, em `last_inbound_at`, em `unread_count` nem no
 *   agente. Pausar a IA também não — ninguém respondeu nada.
 * - **não apaga nada quando o app REMOVE o contato do endereço**: `remove` vem
 *   sem nome (a referência da Meta diz que o nome sai junto), não tem o que
 *   gravar, e apagar cadastro do CRM por causa da agenda do celular perderia
 *   histórico sem a #1632 provar que é para isso. É o mesmo recuo deliberado do
 *   `ignored` de cima: sem prova, não escreve.
 *
 * Como não há mensagem, o evento também não traz timestamp — nenhum aqui leria.
 */
export async function ingestMetaAppContactSync(
  admin: Admin,
  e: AppContactSyncEvent,
  dono: ChannelTenantScope & {
    /** Ver `ingestMetaInbound`: sessão já resolvida pelo token (canal parceiro). */
    channelSessionId?: string;
  },
  /**
   * Quais telefones DESTE lote já foram respondidos como apagados a pedido, com
   * UMA consulta pelo lote (`perguntarTitularesApagadosNoLote`, migration 9321).
   * Quem ingere um webhook inteiro passa isto para não pagar uma pergunta por
   * contato. Ausente = pergunta sozinho, para este número (ingestão avulsa).
   */
  apagadosNoLote?: ApagadosNoLote,
): Promise<IngestOutcome> {
  // Sem nome não há o que gravar — `remove` vem sem nome de propósito.
  const nome = e.name?.trim() ?? "";
  if (!nome) return { status: "ignored", reason: "sem_nome" };

  let sessao: { id: string; organization_id: string } | null;
  if (dono.channelSessionId) {
    sessao = { id: dono.channelSessionId, organization_id: dono.organizationId };
  } else {
    try {
      sessao = await sessionByPhoneNumberId(admin, dono.organizationId, e.phoneNumberId);
    } catch (err) {
      return falhouNaSessao(err);
    }
  }
  // Sessão não é dona do número: o endereço é de OUTRO número, e nada do que ele
  // tem pode cair nesta organização.
  if (!sessao) return { status: "no_session" };

  const orgId = sessao.organization_id;
  const telefone = `+${e.phone.replace(/\D/g, "")}`;

  // Mesma guarda da recebida e do eco: do número interno de avisos não nasce
  // contato (a própria `ehNumeroInternoDeAviso` documenta esse desenho). Aqui não
  // há mensagem a registrar como ignorada — o desfecho `ignored` já diz.
  if (await ehNumeroInternoDeAviso(admin, orgId, { kind: "phone", phone: telefone, lid: null })) {
    return { status: "ignored", reason: "numero_interno_de_aviso" };
  }

  // Titular apagado a pedido (LGPD) não volta pela agenda do app. A anonimização
  // ZERA o telefone do cadastro (`phone_number = null`), então
  // `findContactByVariants` não acha a ficha e `fn_upsert_wa_contact` — que casa
  // contato só por `phone_number`/`wa_lid` — INSERIRIA uma ficha nova com o
  // número e o nome da agenda. A pergunta vem antes de qualquer escrita, com a
  // mesma régua do importador de histórico (`lib/channels/historico/rodada.ts`):
  // na dúvida (erro ou resposta que não é sim/não) NÃO cria — falha fechada.
  // O evento da agenda não traz LID, então a pergunta é só pelo telefone.
  //
  // Em LOTE a pergunta já foi feita uma vez, pelo chamador, para todos os
  // contatos do webhook (`perguntarTitularesApagadosNoLote`, migration 9321):
  // N consultas viram UMA, e nenhuma por contato. Sem o conjunto, pergunta aqui.
  const telefoneCanonico = canonicalPhoneBR(telefone);
  if (apagadosNoLote) {
    if (apagadosNoLote.has(telefoneCanonico)) {
      return { status: "ignored", reason: MOTIVO_TITULAR_APAGADO };
    }
  } else {
    const { data: apagado, error: erroApagado } = await admin.rpc(
      "fn_titular_apagado_a_pedido" as never,
      { p_org: orgId, p_telefone: telefoneCanonico, p_lid: null } as never,
    );
    if (erroApagado || typeof apagado !== "boolean") {
      return falhou("titular_apagado", erroApagado);
    }
    if (apagado) return { status: "ignored", reason: MOTIVO_TITULAR_APAGADO };
  }

  // A ficha que JÁ está anonimizada também não recebe nada de volta — inclusive
  // quando a marca da 0750 não existe, porque a anonimização é anterior a ela e
  // não tem backfill possível (o telefone já tinha sido zerado). Achada por
  // variante ou por telefone extra, ela é pulada: o `.eq("is_anonymized", false)`
  // que o update do nome já tinha não impedia o upsert de criar o telefone.
  const existente = await encontrarContatoPorTelefoneComAnonimizacao(admin, orgId, e.phone);
  if (existente?.is_anonymized) return { status: "ignored", reason: MOTIVO_CONTATO_ANONIMIZADO };
  const phone = existente?.phone_number
    ? canonicalPhoneBR(existente.phone_number)
    : canonicalPhoneBR(telefone);

  const { data: contactId, error: erroContato } = await admin.rpc(
    "fn_upsert_wa_contact" as never,
    {
      p_org: orgId,
      p_kind: "phone",
      p_phone: phone,
      p_lid: null,
      // Mesma grafia do `from`/`to` das mensagens: a identidade wa, não o `+`.
      p_chat_id: e.phone,
      // NUNCA o nome da agenda: `p_notify` vira `display_name`, que o `{{nome}}` das campanhas lê.
      p_notify: null,
    } as never,
  );
  if (erroContato || !contactId) {
    return falhou("contato", erroContato);
  }

  const { error: erroNome } = await admin
    .from("contacts")
    .update({ address_book_name: nome.slice(0, 200) })
    .eq("id", contactId as string)
    .eq("organization_id", orgId)
    .eq("is_anonymized", false);
  if (erroNome) {
    return falhou("nome_da_agenda", erroNome);
  }

  return { status: "synced", contactId: contactId as string };
}

/**
 * A REAÇÃO recebida pelo canal oficial (#2797, fatias 1 e 2).
 *
 * O evento nasce no normalizador (`parseMetaWebhook`, `kind: "reaction"`) e o
 * que este caminho FAZ é tudo o que a issue pede — e nada além:
 *
 *   - grava linha `type='reaction'` LIGADA ao alvo (`reply_to_message_id` +
 *     `metadata.reaction = { emoji, target_external_id, author }`);
 *   - emoji vazio (o usuário REMOVEU a reação) apaga a anterior do MESMO autor
 *     sobre o MESMO alvo;
 *   - sem alvo no CRM: descartada com log — nunca linha cega;
 *   - NÃO carimba a conversa: não há `marcarConversaComMensagem` aqui, então a
 *     reação não move `last_message_at`, não abre a janela de 24h, não gera
 *     prévia nem contador de não lidas. Ela não é mensagem.
 *
 * O que também NÃO roda, de propósito: `aplicarEfeitosPosEntrada`. Opt-out,
 * nascimento de lead e despacho do agente são efeitos de mensagem QUE CHEGA, e
 * um 👍 não pede resposta — "não acordar a IA por reação" é a fatia seguinte da
 * mesma issue, e o caminho dela já começa aqui sem reescrita.
 */
export async function ingestMetaReaction(
  admin: Admin,
  e: ReactionEvent,
  dono: ChannelTenantScope & {
    /** Ver `ingestMetaInbound`: sessão já resolvida pelo token (canal parceiro). */
    channelSessionId?: string;
  },
): Promise<IngestOutcome> {
  let sessao: { id: string; organization_id: string } | null;
  if (dono.channelSessionId) {
    sessao = { id: dono.channelSessionId, organization_id: dono.organizationId };
  } else {
    try {
      sessao = await sessionByPhoneNumberId(admin, dono.organizationId, e.phoneNumberId);
    } catch (err) {
      return falhouNaSessao(err);
    }
  }
  // Número que não administramos: 200 e nada gravado, como nas outras duas.
  if (!sessao) return { status: "no_session" };
  const orgId = sessao.organization_id;

  // Mesma guarda da recebida e do eco: do número interno de avisos não nasce
  // linha nenhuma, nem a de um gesto.
  if (
    await ehNumeroInternoDeAviso(admin, orgId, {
      kind: "phone",
      phone: `+${e.from.replace(/\D/g, "")}`,
      lid: null,
    })
  ) {
    await registrarMensagemIgnorada(admin, orgId, { direction: "inbound", sessionId: sessao.id });
    return { status: "ignored", reason: "numero_interno_de_aviso" };
  }

  const desfecho = await gravarReacaoDeMensagem(admin, {
    organizationId: orgId,
    channelSessionId: sessao.id,
    externalId: e.externalId,
    alvoExternalId: e.targetExternalId,
    // O `wamid` é canônico dos dois lados (o envio e o recebimento gravam o
    // MESMO id inteiro), então não há segunda forma a tentar nem sufixo.
    candidatosDoAlvo: [e.targetExternalId],
    sufixoDoAlvo: null,
    emoji: e.emoji,
    // A grafia do autor neste canal é o `wa_id`. Ela só precisa ser estável
    // DENTRO do canal: o apagão da remoção corre na mesma organização e no
    // mesmo alvo, que é onde só o autor separa.
    author: e.from,
    // A Cloud API não entrega reação NOSSA: o gesto que chega é do contato.
    direction: "inbound",
    sentAt: e.sentAt.toISOString(),
    // Sem `sent_via`: o canal oficial não tem esse carimbo (idem a recebida).
    sentVia: null,
    canal: "meta",
  });

  if (desfecho.status === "falha") {
    return {
      status: "failed",
      reason: desfecho.motivo,
      transitoria: ehFalhaTransitoria({ code: desfecho.codigo }),
    };
  }
  // O descarte com log já saiu de `gravarReacaoDeMensagem`; aqui fica o
  // desfecho contável que a rota escreve no corpo da resposta.
  if (desfecho.status === "sem_alvo") return { status: "ignored", reason: "reacao_sem_alvo" };
  if (desfecho.status === "duplicada") return { status: "duplicate" };
  // `gravada` e `removida` são a mesma entrega vista pelos dois lados. A
  // remoção apagou uma linha, então não há `messageId` a reportar — `""` é o
  // valor que o chamador já trata como "sem mensagem" nos outros caminhos.
  if (desfecho.status === "gravada" && e.emoji) {
    await abrirTurnoDaReacaoSeLigado(admin, orgId, sessao.id, desfecho);
  }
  return {
    status: "ingested",
    messageId: desfecho.status === "gravada" ? (desfecho.messageId ?? "") : "",
    conversationId: desfecho.conversationId,
  };
}

/**
 * #6519 — com a opção do agente ligada, a reação à ÚLTIMA mensagem do agente
 * (IA) abre um turno como se fosse um texto. Nada aqui pode derrubar a
 * ingestão: a reação já está gravada e a falha de leitura vira log.
 *
 * A decisão é toda fail-closed: sem alvo legível, alvo que não é outbound da
 * IA, alvo que não é a última mensagem enviada, ou agente que não atende esta
 * conversa/está assistido ⇒ fica só o registro, o comportamento de antes.
 */
async function abrirTurnoDaReacaoSeLigado(
  admin: Admin,
  orgId: string,
  sessionId: string,
  desfecho: Extract<DesfechoDaReacao, { status: "gravada" }>,
): Promise<void> {
  const alvo = desfecho.alvo;
  if (!desfecho.messageId || !alvo || !desfecho.contactId) return;
  if (alvo.direction !== "outbound" || alvo.sentVia !== "ai" || alvo.type === "reaction") return;
  try {
    const { data: ultima, error: erroUltima } = await admin
      .from("messages")
      .select("id")
      .eq("organization_id", orgId)
      .eq("conversation_id", desfecho.conversationId)
      .eq("direction", "outbound")
      .neq("type", "reaction")
      .order("sent_at", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (erroUltima) throw new Error(erroUltima.message ?? "erro");
    const ultimoEnviadoId = (ultima as { id?: string } | null)?.id ?? null;
    if (!reacaoQualificaContraAlvo(alvo, ultimoEnviadoId)) return;

    const { data: conversa, error: erroConversa } = await admin
      .from("conversations")
      .select("active_ai_agent_id, channel_session_id, status, service_revision, current_demanda_id")
      .eq("organization_id", orgId)
      .eq("id", desfecho.conversationId)
      .maybeSingle();
    if (erroConversa) throw new Error(erroConversa.message ?? "erro");
    const c = conversa as {
      active_ai_agent_id?: string | null;
      channel_session_id?: string | null;
      status?: string | null;
      service_revision?: number | null;
      current_demanda_id?: string | null;
    } | null;

    const { data: agentes, error: erroAgentes } = await admin
      .from("ai_agents")
      .select(
        "id, channel, kind, is_active, paused_at, operation_mode, published_version_id, archived_at, priority, created_at, " +
          "versao:ai_agent_versions!ai_agents_published_version_id_fkey(status, channel_session_id, trigger_config)",
      )
      .eq("organization_id", orgId)
      .is("archived_at", null);
    if (erroAgentes) throw new Error(erroAgentes.message ?? "erro");

    const ligada = opcaoDoAgenteDaConversaCom(
      (agentes ?? []) as unknown as AgenteComVersao[],
      { channelSessionId: c?.channel_session_id ?? sessionId, activeAgentId: c?.active_ai_agent_id ?? null },
      lerReacaoAbreTurno,
    );
    if (ligada !== true) return;

    // A FRONTEIRA DO ATENDIMENTO. O `inbound_turn` só roda se a mensagem que o
    // abriu traz o carimbo do episódio (`fn_job_service_boundary` lê
    // `messages.service_revision`); sem ele o worker cancela o turno como
    // `service_boundary_stale` antes do modelo. A recebida de texto ganha o
    // carimbo do gatilho `fn_demanda_abre_no_inbound`, que pula a reação de
    // propósito: um gesto não reabre conversa nem abre demanda. Então a reação
    // que vai abrir turno recebe aqui o carimbo do episódio EM CURSO — o mesmo
    // que o texto ganha numa conversa aberta — e nunca reabre nada: conversa
    // encerrada, demanda fechada ou carimbo que não pegou ficam sem turno.
    //
    // DECISÃO (#6683): o carimbo dispara `trg_appointment_inbound` (AFTER UPDATE
    // OF service_revision), e a reação passa a CONTAR COMO RESPOSTA — cancela a
    // recuperação de quem faltou à consulta com "O cliente respondeu. Revise o
    // próximo passo.". É de propósito: um 👍 à mensagem do agente é engajamento.
    // Só a reação que abre turno é carimbada; com a opção desligada, a reação
    // segue sem carimbo e não cancela nada. O cabeçalho da migration 0684 no
    // baseline ("o gatilho nunca a vê") ficou desatualizado por isto.
    if (!c || typeof c.service_revision !== "number" || ["closed", "resolved", "archived"].includes(c.status ?? "")) return;
    let demandaRevision: number | null = null;
    if (c.current_demanda_id) {
      const { data: demanda, error: erroDemanda } = await admin
        .from("demandas")
        .select("revision, fechada_em")
        .eq("organization_id", orgId)
        .eq("id", c.current_demanda_id)
        .maybeSingle();
      if (erroDemanda) throw new Error(erroDemanda.message ?? "erro");
      const d = demanda as { revision?: number | null; fechada_em?: string | null } | null;
      if (!d || d.fechada_em || typeof d.revision !== "number") return;
      demandaRevision = d.revision;
    }
    const { data: carimbada, error: erroCarimbo } = await admin
      .from("messages")
      .update({
        service_revision: c.service_revision,
        demanda_id: c.current_demanda_id ?? null,
        demanda_revision: demandaRevision,
      })
      .eq("organization_id", orgId)
      .eq("id", desfecho.messageId)
      .is("service_revision", null)
      .select("id");
    if (erroCarimbo) throw new Error(erroCarimbo.message ?? "erro");
    if (!Array.isArray(carimbada) || carimbada.length !== 1) return;

    const { error } = await admin.rpc("emit_event" as never, {
      p_event_type: "ai_agent.dispatch_requested",
      p_entity_kind: "message",
      p_entity_id: desfecho.messageId,
      p_payload: {
        organization_id: orgId,
        conversation_id: desfecho.conversationId,
        contact_id: desfecho.contactId,
        channel_session_id: c?.channel_session_id ?? sessionId,
        inbound_message_id: desfecho.messageId,
        reacao: true,
      },
      p_metadata: { source: "meta.reaction", request_id: null },
      p_organization_id: orgId,
    } as never);
    if (error) {
      logger.warn("meta.ingest: emit ai_agent.dispatch_requested da reação falhou", {
        organization_id: orgId,
        message_id: desfecho.messageId,
        detail: error.message.slice(0, 160),
      });
    }
  } catch (err) {
    logger.warn("meta.ingest: reação não abriu turno — leitura falhou", {
      organization_id: orgId,
      message_id: desfecho.messageId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "unknown",
    });
  }
}
