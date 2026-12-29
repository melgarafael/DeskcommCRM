/**
 * GET|POST /api/v1/webhooks/meta/[token] — webhook da WhatsApp Cloud API.
 *
 * `GET` é o handshake de verificação: a Meta só começa a entregar eventos depois
 * que o endpoint devolve `hub.challenge` **em texto puro**. Envelopar em
 * `{data:...}` (o wrapper padrão da nossa API) faz a verificação falhar com uma
 * mensagem inútil no dashboard — por isso esta é a única rota do repo que
 * responde texto cru, e está aqui escrito o motivo.
 *
 * `POST` verifica HMAC **SHA-256** com o App Secret, e só então age. O outro canal
 * do repo usa SHA-512 com segredo por sessão — não reaproveite a verificação dele;
 * o detalhe está em `lib/channels/meta/webhook.ts`.
 *
 * Por que ainda existe token no path se o App Secret é global: o segredo é do APP,
 * e um app serve N WABAs de N organizações. O token amarra o payload a UMA org
 * antes de qualquer escrita — sem ele, quem conhecesse o App Secret escreveria em
 * qualquer tenant.
 *
 * Há UMA exceção ao App Secret: o número conectado pelo serviço de conexão chega
 * assinado por ele, com um segredo só daquele número. Quem confere e desembrulha é
 * `lib/channels/servico-de-conexao/entrega.ts`; daí em diante o corpo é o da Meta.
 *
 * ─── De onde vêm as duas credenciais (issue #850, migration 0257) ─────────────
 *
 * Do BANCO (`platform_meta_app`), não do ambiente: as duas são da INSTALAÇÃO
 * inteira, não da organização — é isto que faz o 2º número conectar sem ninguém
 * voltar na VPS para editar `.env` e reiniciar. O `.env` continua sendo o PISO
 * (rollback, e clone que ainda não aplicou a migration) e as duas fontes NÃO se
 * misturam: segredo de um lado com verify token do outro é um app que não existe,
 * e a falha é um 401 calado que ninguém liga a configuração. A precedência, o TTL
 * e esse motivo estão escritos em `lib/channels/meta/app.ts`.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { lerCorpoComTeto, TETO_DO_AVISO_DE_CANAL } from "@/lib/api/corpo-com-teto";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { appDaMeta } from "@/lib/channels/meta/app";
import { avisarStatusDoModelo, desfechoDoAviso } from "@/lib/channels/meta/aviso-do-modelo";
import { lerEnvelopeMeta } from "@/lib/channels/meta/envelope";
import {
  arquivarEntregaAceita,
  arquivarEntregaDaMeta,
  MOTIVO_DO_CONTRATO_VIOLADO,
  registrarRecusaDoWebhookMeta,
} from "@/lib/channels/meta/recusa-do-webhook";
import { parseMetaWebhook, verificationChallenge, verifyMetaSignature } from "@/lib/channels/meta/webhook";
import { statusUpdate } from "@/lib/channels/meta/status-update";
import {
  ingestMetaAppContactSync,
  ingestMetaEcho,
  ingestMetaInbound,
  ingestMetaReaction,
  type IngestOutcome,
} from "@/lib/channels/meta/ingest";
import {
  metaSessionByWebhookToken,
  metaSessaoDoStatus,
  metaSessaoUnicaDoStatus,
} from "@/lib/channels/meta/session";
import {
  MOTIVO_CONTATO_ANONIMIZADO,
  MOTIVO_TITULAR_APAGADO,
  perguntarTitularesApagadosNoLote,
  type ApagadosNoLote,
} from "@/lib/channels/meta/titular-apagado";
import { fecharArquivoDoWebhook } from "@/lib/channels/arquivo-de-webhook";
import { abrirEntregaDoServico, veioDoServico } from "@/lib/channels/servico-de-conexao/entrega";
import { logger } from "@/lib/logger";
import {
  emitirFalhaDeEntrega,
  telefoneDoEmbed,
  type EmbedDoContato,
} from "@/lib/messaging/falha-de-entrega";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ token: string }>;
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const { token } = await ctx.params;
  const session = await metaSessionByWebhookToken(token);
  if (!session) return comIdDaRequisicao(new NextResponse("not found", { status: 404 }), req);

  // Do BANCO (platform_meta_app, migration 0257), com o `.env` como piso: é a
  // credencial da INSTALAÇÃO inteira, não da organização — e um clone que ainda
  // não aplicou a migration continua verificado pelo ambiente. Não lança nunca;
  // a precedência e o porquê estão em `lib/channels/meta/app.ts`.
  const { verifyToken } = await appDaMeta();
  const challenge = verificationChallenge(req.nextUrl.searchParams, verifyToken ?? "");
  if (challenge === null) return comIdDaRequisicao(new NextResponse("forbidden", { status: 403 }), req);

  // Texto puro, sem wrapper — ver o cabeçalho.
  return comIdDaRequisicao(new NextResponse(challenge, {
    status: 200,
    headers: { "content-type": "text/plain" },
  }), req);
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const requestId = randomUUID();
  const { token } = await ctx.params;

  const session = await metaSessionByWebhookToken(token);
  if (!session) return fail("not_found", "unknown webhook token", 404, { requestId });

  const lido = await lerCorpoComTeto(req, TETO_DO_AVISO_DE_CANAL, { requestId });
  if (!lido.ok) return lido.response;
  let rawBody = await lido.corpo.text();
  if (veioDoServico(req.headers)) {
    // Número conectado pelo serviço de conexão: quem assina é ele, com o segredo
    // DESTE número, e o corpo é o da Meta embrulhado. Conferido e desembrulhado aqui,
    // o resto da rota segue igual, inclusive o arquivo e a retomada.
    const entrega = await abrirEntregaDoServico(createAdminClient(), session, { rawBody, headers: req.headers });
    if (!entrega.ok) {
      // O motivo vai ao log e não à resposta: `fora_do_prazo` é o relógio deste
      // servidor errado, e sem isto ele seria igual a uma assinatura forjada.
      logger.warn("[meta.webhook] entrega do serviço de conexão recusada", {
        request_id: requestId,
        channel_session_id: session.id,
        motivo: entrega.motivo,
      });
      if (entrega.motivo === "banco_indisponivel") {
        return fail("upstream_unavailable", "banco indisponível — reentregue o evento", 503, { requestId });
      }
      if (entrega.motivo === "json_invalido") return fail("invalid_request", "invalid_json", 400, { requestId });
      return fail("unauthorized", "invalid_signature", 401, { requestId });
    }
    rawBody = entrega.envelope;
  } else {
    // Do mesmo lugar que o handshake: BANCO primeiro, `.env` como piso (0257). Sem
    // segredo nenhum configurado a verificação devolve `false` e a entrega morre em
    // 401 — que é o desfecho de hoje, e não um 500.
    const { appSecret } = await appDaMeta();
    if (!verifyMetaSignature(rawBody, req.headers.get("x-hub-signature-256"), appSecret ?? "")) {
      return fail("unauthorized", "invalid_signature", 401, { requestId });
    }
  }

  // O admin nasce ANTES da leitura do contrato porque a recusa também grava:
  // ela arquiva o corpo cru em `webhook_events_log` (ver
  // `lib/channels/meta/recusa-do-webhook.ts`).
  const admin = createAdminClient();

  // ─── O contrato do fio, ANTES do parser ───────────────────────────────────
  //
  // Isto era `JSON.parse(rawBody)` seguido de um `as`: cast, que não confere
  // nada em execução. `parseMetaWebhook` então faz `for (const entry of
  // envelope.entry ?? [])` — e `for...of` sobre um número LANÇA. Não há
  // try/catch em volta: a exceção subia sem ninguém tratá-la (o framework
  // responde 5xx) e a Meta reentregava em backoff um corpo que nunca melhora.
  //
  // 200 e NÃO 400 (issue #290, item 3): o 4xx faz a Meta reentregar o MESMO
  // corpo em backoff por horas — e reentrega em excesso é caminho para a WABA
  // ser suspensa. Um corpo fora do contrato não melhora com reentrega: ele é o
  // fio que mudou, e quem precisa saber disso é quem opera. Por isso o
  // desfecho é o do canal por QR (que já está na main): 200, corpo cru
  // arquivado com `status = 'error'` e o motivo, log estruturado e um aviso na
  // Central. O corpo do 200 diz que houve recusa (`accepted: false`) — não
  // finge que processou.
  //
  // O JSON quebrado continua 400 e é OUTRO caso: com HMAC válido ele só pode
  // vir de quem assinou um corpo que nunca foi o protocolo (a Meta assina o
  // que envia, e um proxy que mutile o corpo derruba a assinatura antes, em
  // 401). Não é o fio mudando de forma — é um corpo que nunca chegou a ser
  // payload.
  const leitura = lerEnvelopeMeta(rawBody);
  if (!leitura.ok) {
    if (leitura.motivo === "json_invalido") {
      return fail("invalid_request", "invalid_json", 400, { requestId });
    }
    const recusa = await registrarRecusaDoWebhookMeta(admin, {
      sessao: session,
      token,
      rawBody,
      headers: req.headers,
      campos: leitura.campos,
      requestId,
    });
    logger.error("[meta.webhook] payload fora do contrato do canal", {
      request_id: requestId,
      estagio: "conteudo",
      campos: leitura.campos,
      log_id: recusa.logId,
      arquivo: recusa.arquivo,
      aviso: recusa.aviso,
    });
    return NextResponse.json(
      {
        received: 0,
        accepted: false,
        outcomes: [`recusado:${MOTIVO_DO_CONTRATO_VIOLADO}`],
        reason: "payload_fora_do_contrato",
        // Mesma frase do dicionário: nada novo para traduzir, e o detalhe
        // operacional vai nos campos de máquina abaixo.
        detail: "payload fora do contrato do canal",
        campos: leitura.campos,
        // `error` = esta entrega acabou de ser arquivada; `ja_arquivado` = a
        // Meta reentregou a mesma entrega; `nao_arquivado` = o banco recusou a
        // escrita (e a resposta NÃO finge que existe linha). Nenhum dos três é
        // "processado".
        arquivo:
          recusa.arquivo === "novo"
            ? "error"
            : recusa.arquivo === "ja_existia"
              ? "ja_arquivado"
              : "nao_arquivado",
      },
      { status: 200, headers: { "X-Request-Id": requestId } },
    );
  }

  const eventos = parseMetaWebhook(leitura.envelope);
  const now = new Date().toISOString();
  /**
   * A entrega com mensagem recebida vai para o arquivo ANTES de processar
   * (#6301). Se o processo cair depois do INSERT da mensagem, a reentrega da
   * Meta vira `duplicate` e não roda mais nada; a linha que ficou aberta é o que
   * o `webhook-replay` retoma (`lib/channels/meta/retomar-entregas.ts`). Só a
   * entrega com mensagem: status e eco são o grosso do volume e não precisam.
   */
  const arquivoId = eventos.some((e) => e.kind === "inbound_message")
    ? await arquivarEntregaAceita(admin, { sessao: session, token, rawBody, headers: req.headers, requestId })
    : null;
  /** Fecha o arquivo só se ESTA entrega terminou os efeitos de toda mensagem dela. */
  let terminouAsMensagens = true;
  /**
   * Desfecho de cada ingestão. Existe porque a versão anterior fazia
   * `await ingestMetaInbound(...)` e DESCARTAVA o retorno: um insert que falhava
   * virava `{"received": 1}` com nada gravado, e "chegou e falhou" ficava
   * indistinguível de "não chegou". Custou uma hora de diagnóstico no lugar errado.
   */
  const desfechos: string[] = [];
  /**
   * O que fazer com a entrega quando um evento dela não entrou. O 200 diz à Meta
   * "guardei", e ela não manda de novo: responder 200 com o banco fora por um
   * instante apagava a mensagem do cliente. Decide no FIM do lote, para um evento
   * que falhou não segurar os outros; a repetição do lote é segura, porque
   * `unique (organization_id, external_id)` devolve `duplicate` para o que já entrou.
   */
  let pedirReentrega = false;
  const falhasPermanentes: string[] = [];
  const anotarFalha = (tipo: string, r: IngestOutcome) => {
    if (r.status !== "failed") return;
    if (r.transitoria) pedirReentrega = true;
    else falhasPermanentes.push(`${tipo}: ${r.reason}`);
  };
  /**
   * A pergunta do apagado a pedido é feita UMA vez por lote, não por contato
   * (`perguntarTitularesApagadosNoLote`, migration 9321). Estados:
   * `undefined` = ainda não perguntou; `null` = perguntou e FALHOU (cada evento
   * cai na pergunta individual da ingestão, que falha fechada sem parar o lote).
   */
  let apagadosDaAgenda: ApagadosNoLote | null | undefined;
  /** Quantos contatos da agenda ficaram de fora por LGPD — vai ao log no fim. */
  let puladosPorTitularApagado = 0;
  let puladosPorContatoAnonimizado = 0;

  for (const e of eventos) {
    // O evento chega carimbado com a WABA; se não for a desta sessão, ignoramos.
    // Confiar no `entry.id` para escolher a org seria aceitar o corpo como fonte.
    if (session.wabaId && e.wabaId && e.wabaId !== session.wabaId) continue;

    if (e.kind === "inbound_message") {
      // A metade que faltava: mensagem do contato vira linha no inbox, move lead,
      // acorda o agente — e carimba `last_inbound_at`, que é o que ABRE a janela
      // de 24h que o gate da Fase 4 calcula.
      // A organização vem do TOKEN DO PATH, nunca do corpo: é a mesma fonte que
      // decide onde os dois updates abaixo escrevem. Sem ela a ingestão
      // resolvia a sessão só pelo `phone_number_id` do payload — e duas
      // organizações com o mesmo número faziam a mensagem ser descartada para
      // as duas, com 200 na resposta (issue #236).
      const r = await ingestMetaInbound(
        admin,
        e,
        { organizationId: session.organizationId },
        { retomadaDisponivel: arquivoId !== null },
      );
      desfechos.push(r.status);
      anotarFalha("mensagem", r);
      // `duplicate` não fecha: pode ser a reentrega de uma entrega que caiu
      // depois do INSERT, e fechar apagaria o único rastro dela. (`failed` não
      // precisa de caso: a transitória responde 503 antes do fechamento, e a
      // permanente fecha como erro pelo arquivamento lá embaixo.)
      if (r.status === "duplicate" || (r.status === "ingested" && r.efeitos !== "concluidos")) {
        terminouAsMensagens = false;
      }
      if (r.status === "failed" || r.status === "no_session") {
        // A falha NÃO fica muda: vai ao log estruturado aqui, e `anotarFalha`
        // decide entre pedir a reentrega e arquivar. `no_session` segue 2xx: é
        // número que não administramos, e reentregar não muda isso.
        console.error("[meta.ingest] inbound não ingerido", {
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    if (e.kind === "reaction") {
      // Reação (#2797): linha LIGADA à mensagem alvo, e sem carimbo nenhum —
      // o carimbo abriria a janela de 24h, moveria a ordenação da Inbox e
      // geraria prévia/contador por um gesto que não é mensagem. Quem grava é
      // `ingestMetaReaction`, que também trata a remoção (emoji vazio) e o
      // descarte de reação sem alvo.
      const r = await ingestMetaReaction(admin, e, { organizationId: session.organizationId });
      desfechos.push(`reacao:${r.status}`);
      anotarFalha("reacao", r);
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] reação não ingerida", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
        });
      }
      continue;
    }

    if (e.kind === "outbound_echo") {
      // Coexistência: resposta dada pelo app WhatsApp Business. Entra na conversa
      // como saída de humano e pausa a IA — ver `ingestMetaEcho`. Mesma política
      // de falha da recebida (`anotarFalha`).
      const r = await ingestMetaEcho(admin, e, { organizationId: session.organizationId });
      desfechos.push(`eco:${r.status}`);
      anotarFalha("eco", r);
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] eco do app não ingerido", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          external_id: e.externalId,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    if (e.kind === "app_contact_sync") {
      // Coexistência: contato criado/editado no ENDEREÇO do app. Entra no CRM com
      // o nome do celular — sem conversa, sem mensagem e sem tocar na IA, porque
      // nada foi trocado (ver `ingestMetaAppContactSync`). Mesma política de
      // falha das outras duas (`anotarFalha`).
      // A pergunta do titular apagado a pedido é do LOTE: uma consulta para
      // todos os contatos desta entrega, feita na primeira vez que um deles
      // aparece. Se ela falhar (`null`), cada evento cai na pergunta individual
      // da ingestão — falha fechada, e o lote continua.
      if (apagadosDaAgenda === undefined) {
        const lote = await perguntarTitularesApagadosNoLote(
          admin,
          session.organizationId,
          eventos.filter((x) => x.kind === "app_contact_sync").map((x) => x.phone),
        );
        apagadosDaAgenda = lote.erro ? null : lote.apagados;
        if (lote.erro) {
          logger.error("[meta.ingest] a pergunta do titular apagado no lote falhou", {
            request_id: requestId,
            erro: lote.erro,
            contatos_no_lote: eventos.filter((x) => x.kind === "app_contact_sync").length,
          });
        }
      }
      const r = await ingestMetaAppContactSync(
        admin,
        e,
        { organizationId: session.organizationId },
        apagadosDaAgenda ?? undefined,
      );
      desfechos.push(`contato:${r.status}`);
      anotarFalha("contato", r);
      if (r.status === "ignored" && r.reason === MOTIVO_TITULAR_APAGADO) {
        puladosPorTitularApagado += 1;
      }
      if (r.status === "ignored" && r.reason === MOTIVO_CONTATO_ANONIMIZADO) {
        puladosPorContatoAnonimizado += 1;
      }
      if (r.status === "failed" || r.status === "no_session") {
        logger.error("[meta.ingest] contato do app não sincronizado", {
          request_id: requestId,
          status: r.status,
          reason: r.status === "failed" ? r.reason : undefined,
          phone_number_id: e.phoneNumberId,
        });
      }
      continue;
    }

    if (e.kind === "template_status") {
      // A revisão da plataforma decide DEPOIS da criação: sem este update o
      // espelho ficava em PENDING até alguém clicar em Sincronizar.
      const { data: espelhados, error: erroDoEspelho } = await admin
        .from("meta_templates")
        .update({ status: e.event, rejected_reason: e.reason, updated_at: now })
        .eq("organization_id", session.organizationId)
        .eq("waba_id", e.wabaId)
        .eq("name", e.templateName)
        .eq("language", e.templateLanguage)
        .select("id");

      // ── O empurrão para olhar (#3635, fatia 3) ─────────────────────────
      //
      // O espelho atualizado é o que a tela mostra; ninguém abre a tela de
      // modelos por acaso. O aviso é o que faz o operador saber que a Meta
      // mexeu no modelo ANTES de a campanha falhar.
      //
      // DEPOIS do update, nunca antes: aviso que chega com o espelho velho
      // contradiz a tela que ele manda abrir. E `avisarStatusDoModelo` não
      // lança — falha dela não pode virar 5xx (a Meta re-entregaria o mesmo
      // evento para sempre) nem desfazer o espelho já gravado.
      //
      // E só quando o update CASOU linha: update de zero linhas volta sem erro,
      // e o aviso de um modelo que este CRM não espelha mandaria abrir uma
      // lista onde ele não aparece.
      let desfecho = "modelo_nao_atualizado";
      if (!erroDoEspelho && (espelhados?.length ?? 0) > 0) {
        desfecho = desfechoDoAviso(
          await avisarStatusDoModelo(
            admin,
            { organizationId: session.organizationId, channelSessionId: session.id },
            e,
          ),
        );
      }
      desfechos.push(desfecho);
      continue;
    }

    let sessaoDoStatus: string | null = session.id;
    const wabaDoStatus = session.wabaId ?? e.wabaId;
    try {
      if (e.phoneNumberId && e.phoneNumberId !== session.phoneNumberId) {
        sessaoDoStatus = wabaDoStatus
          ? await metaSessaoDoStatus(session.organizationId, e.phoneNumberId, wabaDoStatus)
          : null;
      } else if (!e.phoneNumberId && wabaDoStatus) {
        sessaoDoStatus = await metaSessaoUnicaDoStatus(
          session.organizationId,
          wabaDoStatus,
          e.externalId,
        );
      }
    } catch {
      return fail("internal_error", "status_session_unavailable", 500, { requestId });
    }
    if (!sessaoDoStatus) {
      desfechos.push("status_sem_sessao");
      continue;
    }

    if (e.status === "failed") {
      // A recusa da plataforma chega DEPOIS do 200 (131047 fora da janela,
      // 131026 número não registrado, 132015 template pausado). O evento inteiro
      // vira colunas como no ramo de baixo — e a falha emite `message.failed`
      // para quem integra (#1614), que até aqui não tinha gatilho nenhum.
      //
      // `.neq("status", "failed")` é o "uma vez": a Meta reentrega o mesmo
      // status enquanto não recebe 2xx, e cada reentegra seria mais um aviso
      // para o sistema do integrador sobre a MESMA falha. Só a primeira
      // atualiza uma linha, e só a primeira devolve linha — `linha` é o gatilho
      // da emissão, então 0 linhas = 0 eventos.
      const { data: linha, error: erroDoStatus } = await admin
        .from("messages")
        .update(statusUpdate(e, now))
        .eq("organization_id", session.organizationId)
        .eq("channel_session_id", sessaoDoStatus)
        .eq("external_id", e.externalId)
        .neq("status", "failed")
        .select(
          "id, conversation_id, contact_id, sent_via, error_code, error_message, contacts:contact_id(phone_number)",
        )
        .maybeSingle();
      if (erroDoStatus) return fail("internal_error", "status_write_unavailable", 500, { requestId });
      if (linha) {
        const falha = linha as {
          id: string;
          conversation_id: string | null;
          contact_id: string | null;
          sent_via: string | null;
          error_code: string | null;
          error_message: string | null;
          // FK de N para 1: o PostgREST devolve OBJETO em tempo de execução,
          // embora a tipagem gerada diga lista. `telefoneDoEmbed` aceita os dois.
          contacts: EmbedDoContato;
        };
        await emitirFalhaDeEntrega(admin, {
          organizationId: session.organizationId,
          source: "meta-status-webhook",
          requestId,
          falha: {
            message_id: falha.id,
            conversation_id: falha.conversation_id,
            contact_id: falha.contact_id,
            contact: telefoneDoEmbed(falha.contacts),
            sent_via: falha.sent_via,
            erro: { codigo: falha.error_code ?? "", titulo: falha.error_message },
          },
        });
      }
    } else {
      // O evento inteiro vira colunas, não só `status`: quando a Meta ACEITA o
      // template e reprova a entrega depois, o motivo só existe aqui. Ver
      // `lib/channels/meta/status-update.ts`.
      //
      // O `delivered_at` como está no banco é lido ANTES: a hora da entrega é
      // de uma vez só e o `read` chega depois do `delivered` — sem olhar a
      // linha, ele reescrevia o instante em que a mensagem tocou o aparelho
      // (#4316). Mesma guarda do `carimbarUmaVez` do canal não-oficial. O
      // `read_at` vem junto pela mesma razão: webhook reentregue não pode
      // mover a hora em que o cliente abriu a mensagem.
      const { data: carimbos, error: erroDosCarimbos } = await admin
        .from("messages")
        .select("delivered_at, read_at")
        .eq("organization_id", session.organizationId)
        .eq("channel_session_id", sessaoDoStatus)
        .eq("external_id", e.externalId)
        .maybeSingle();
      if (erroDosCarimbos) return fail("internal_error", "status_read_unavailable", 500, { requestId });
      const { error: erroDoStatus } = await admin
        .from("messages")
        .update(statusUpdate(e, now, carimbos ?? {}))
        .eq("organization_id", session.organizationId)
        .eq("channel_session_id", sessaoDoStatus)
        .eq("external_id", e.externalId);
      if (erroDoStatus) return fail("internal_error", "status_write_unavailable", 500, { requestId });
    }
  }

  // O que ficou de fora por LGPD NÃO pode sumir em silêncio: a rota responde 200
  // e `outcomes` só diz `contato:ignored`. O contador diz QUANTOS (nunca o
  // telefone: PII não vai para o log), e só aparece quando houve pulo.
  if (puladosPorTitularApagado > 0 || puladosPorContatoAnonimizado > 0) {
    logger.info("[meta.ingest] contatos da agenda não sincronizados por LGPD", {
      request_id: requestId,
      organization_id: session.organizationId,
      pulados_por_titular_apagado: puladosPorTitularApagado,
      pulados_por_contato_anonimizado: puladosPorContatoAnonimizado,
    });
  }

  // Tentar de novo conserta: mesma resposta do canal por QR. A Meta reentrega
  // tudo que não recebe 2xx, com frequência decrescente, por até 7 dias.
  if (pedirReentrega) {
    return fail("upstream_unavailable", "banco indisponível — reentregue o evento", 503, { requestId });
  }

  // Com falha permanente, quem fecha a linha (como erro, com o motivo) é o
  // arquivamento logo abaixo.
  if (arquivoId && terminouAsMensagens && falhasPermanentes.length === 0) {
    await fecharArquivoDoWebhook(admin, arquivoId, { status: "processed", validSignature: true });
  }

  // Tentar de novo NÃO conserta: 200, e o corpo cru fica no arquivo com o motivo.
  if (falhasPermanentes.length > 0) {
    await arquivarEntregaDaMeta(
      admin,
      { sessao: session, token, rawBody, headers: req.headers, requestId },
      `ingestao: ${falhasPermanentes.join("; ")}`,
    );
  }

  // 200 para entregas processadas, inclusive para evento que não nos
  // interessa: a Meta re-entrega tudo que não recebe 2xx, e recusar o que
  // ignoramos vira re-tentativa em backoff por horas.
  // `outcomes` no corpo: quem depura vê o que aconteceu com cada evento em vez de
  // ler um contador que não distingue sucesso de falha.
  return comIdDaRequisicao(NextResponse.json(
    { received: eventos.length, outcomes: desfechos },
    { status: 200 },
  ), requestId);
}
