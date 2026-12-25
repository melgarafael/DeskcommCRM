/**
 * Adapter do canal intermediado — o transporte de um BSP.
 *
 * Burro como os dois irmãos: traduz formato e nada mais. Se aparecer aqui um
 * `if` sobre janela de 24h, cap diário ou horário, o desenho vazou — essas
 * regras vivem na cadeia `before_send` (doutrina `restricao-de-canal.md`).
 *
 * ─── A diferença que morde quem copia o adapter do canal oficial ────────────
 *
 * Os dois canais existentes DERIVAM o destinatário do contato: um monta o
 * chatId a partir do telefone, o outro usa o E.164 em dígitos. **Este não.**
 * Quem endereça é um id de thread que o intermediário inventa, e que chega pelo
 * webhook. Medido contra a API real, não lido da doc:
 *
 *   POST /v1/inbox/conversations/6a3580f68fcd5b3a5b946bf8/messages  → 200
 *   { success: true, data: { messageId: "wamid.HBgMNTk1...", conversationId } }
 *
 * Por isso `send` exige `providerConversationId`. Sem ele NÃO existe envio de
 * texto livre: o endpoint que aceita telefone exige template e devolve
 * `TEMPLATE_REQUIRED`, que é o caminho de reengajamento, não o de resposta.
 *
 * `resolveRecipient` continua devolvendo o telefone porque é o que identifica o
 * contato para o resto do sistema (dedup de eco, log, abertura de conversa por
 * template) — mas não é o que endereça este envio.
 *
 * ─── Duas coisas medidas na API, não supostas ───────────────────────────────
 *
 * 1. O `messageId` devolvido é um **wamid da Meta**, não um id do
 *    intermediário. É o mesmo espaço de identificador do canal oficial, então
 *    o eco do webhook casa direto e não precisa de `echoExternalIds`.
 * 2. Os dois endpoints devolvem a MESMA forma (`data.messageId`), mas com
 *    status HTTP diferentes — 201 ao abrir a conversa, 200 ao responder nela.
 *    Ler `res.ok` e não o código exato é o que faz os dois caminhos
 *    conviverem.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { lerMidiaComTeto } from "@/lib/messaging/media/ler-midia-com-teto";
import type { FetchedMedia } from "@/lib/messaging/media/types";

import { resolveZernioCreds } from "../zernio/credentials";
import { zernioTemplateOps } from "../zernio/templates";
import { zernioReportConversion } from "../zernio/conversoes";
import { parametrosDoParceiro } from "../zernio/parametros-do-modelo";
import type { TemplateContract } from "../meta/template-contract";
import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { enderecoDaMidiaDoProvedor, zernioMediaFetchInit } from "../zernio/webhook";
import { FalhaDeEnvioDoCanal, naturezaDoStatusHttp } from "../falha-de-envio";
import { DETALHE_NAO_RECEBE, PREFIXO_ENVIO_RESTRITO } from "../defeito-do-numero";
import { marcaDeEspera, segundosDoRetryAfter } from "../erro-da-plataforma";
import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";

/** O mesmo prazo do download no WAHA. */
const MEDIA_TIMEOUT_MS = 30_000;

/** Só dígitos. `+595 (99) 173-3685` → `595991733685`. */
function toE164Digits(raw: string): string {
  return raw.replace(/\D/g, "");
}

/** `kind` do envelope → o par (attachmentType, voiceNote) que a API espera. */
function attachmentFields(env: OutboundEnvelope): Record<string, unknown> {
  if (!env.media) return {};
  const base: Record<string, unknown> = {
    attachmentUrl: env.media.url,
    ...(env.media.filename ? { attachmentName: env.media.filename } : {}),
  };
  // A legenda só acompanha o anexo que vira MENSAGEM. Numa nota de voz ela
  // sobra: a bolha de voz não tem legenda, e mandá-la como `message` de um
  // anexo de voz ou é ignorada pela API ou vira texto solto na conversa —
  // então a nota de voz sai sem `message`, como nos outros adapters (issue
  // #3266). Imagem, vídeo e documento seguem levando a legenda.
  const legenda: Record<string, unknown> = env.media.caption ? { message: env.media.caption } : {};
  switch (env.kind) {
    case "image":
      return { ...base, ...legenda, attachmentType: "image" };
    case "video":
      return { ...base, ...legenda, attachmentType: "video" };
    case "audio":
      // `voiceNote: true` é o que faz virar BOLHA DE VOZ. A API aceita a flag
      // mas NÃO converte: exige ogg/opus mono, igual ao canal oficial. Mandar
      // mp3 com a flag entrega anexo de música — por isso a capability declara
      // `opus-only`, e a conversão é de quem prepara a mídia, não daqui.
      // Sem `legenda`: bolha de voz não leva legenda.
      return { ...base, attachmentType: "audio", voiceNote: true };
    default:
      return { ...base, ...legenda, attachmentType: "file" };
  }
}

export const zernioAdapter: ChannelAdapter = {
  provider: "zernio",

  /**
   * Telefone em dígitos — é o `participantId` da API.
   *
   * Grupo devolve `null`: a API de grupos deste canal é outro recurso
   * (`/wa-groups`), com id próprio, e fingir que um chatId de grupo cabe aqui
   * mandaria a mensagem para o lugar errado.
   */
  resolveRecipient(input: RecipientInput): string | null {
    if (input.isGroup) return null;

    const doIdentity = input.waIdentity?.startsWith("phone:")
      ? input.waIdentity.slice("phone:".length)
      : null;
    const bruto = doIdentity ?? input.phoneNumber ?? null;
    if (bruto) {
      const digitos = toE164Digits(bruto);
      if (digitos.length > 0) return digitos;
    }

    // Sem telefone, devolve o id opaco da plataforma em vez de `null`.
    //
    // Medido em produção: um contato do rollout novo chega com BSUID e o envio
    // parava em `missing_phone_number` — mas para ESTE canal o telefone não
    // endereça nada. Quem endereça é a thread; `to` só existe para o handler
    // saber que há um destinatário conhecido, e um id de plataforma é um
    // destinatário conhecido.
    //
    // Devolver `null` aqui é dizer "não há como falar com esta pessoa", e é
    // falso: acabamos de receber uma mensagem dela.
    const opaco = input.waIdentity?.includes(":")
      ? input.waIdentity.slice(input.waIdentity.indexOf(":") + 1)
      : null;
    return opaco && opaco.length > 0 ? opaco : null;
  },

  /**
   * SEMPRE `true`, e isso não é preguiça: para este canal a pergunta não tem
   * resposta síncrona honesta.
   *
   * A credencial vive na SESSÃO (cifrada no banco), não no ambiente — foi a
   * decisão da 0118, para que duas organizações possam ter contas diferentes na
   * mesma instalação. `isConfigured` é síncrono e não pode consultar o banco,
   * então olhar só o env responde "não configurado" para toda instalação que
   * conectou pela tela.
   *
   * Medido em produção: o handler gravava `queued` com
   * `queued_reason: zernio_not_configured` e NUNCA chamava `send` — a mensagem
   * ficava parada no inbox, sem erro, com o canal conectado e funcionando.
   *
   * O custo de responder `true` é que `send` precisa ser quem desiste — e ele
   * LANÇA em vez de devolver `{externalId: null}`, para o handler gravar
   * `failed` com motivo em vez de um `sent` sem id, que diria "enviado" para
   * algo que nunca saiu.
   */
  isConfigured(): boolean {
    // Sempre `true`, e NÃO `zernioCredsFromEnv() !== null` — que é o que a
    // `main` trazia. Esta é uma divergência DELIBERADA, resolvida aqui a favor
    // do lado do fork, e vale registrar por quê.
    //
    // A preocupação do lado de lá é real e continua valendo: o par
    // `isConfigured() === true  ⟹  há credencial` não pode abrir, porque o
    // handler grava `status:'sent'` quando `send()` não lança. Só que quem
    // fecha esse par mudou de lugar: `send()` LANÇA `zernio_not_configured`
    // quando não acha credencial nem na sessão nem no ambiente. O caso que
    // aquele comentário descreve — "devolve `{externalId: null}` SEM lançar" —
    // não existe mais neste arquivo.
    //
    // E exigir env aqui REINTRODUZ um defeito medido: `resolveZernioCreds`
    // procura primeiro na SESSÃO (conta conectada pela tela) e só depois no
    // ambiente. Uma instalação que conectou pelo botão tem a credencial no
    // banco e nada no `.env` — com a checagem por env, `isConfigured()` diria
    // "não configurado" para um canal que está conectado e funcionando, e toda
    // mensagem ficaria parada em `queued` sem nunca tentar sair. Foi exatamente
    // esse o bug do commit "canal conectado pela tela ficava não configurado".
    //
    // O método é síncrono e não pode consultar o banco; por isso ele não é o
    // lugar de decidir. Quem decide é `send()`, que pode.
    return true;
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    if (envelope.kind === "contact") {
      throw new Error("zernio_contact_not_supported: envio de cartão de contato não suportado neste canal.");
    }
    const admin = createAdminClient();
    const creds = await resolveZernioCreds(admin, {
      organizationId: envelope.organizationId,
      accountId: envelope.sessionRef,
    });
    // LANÇA, não devolve null: com `isConfigured` sempre true, quem desiste é
    // este ponto — e `{externalId: null}` faria o handler gravar `sent` sem id,
    // dizendo "enviado" para algo que nunca saiu.
    if (!creds) {
      throw new Error(
        "zernio_not_configured: nenhuma credencial para esta conta (nem na sessão, nem no ambiente).",
      );
    }

    // Sem thread conhecida não há envio livre. Falhar aqui, com mensagem que
    // nomeia o motivo, é melhor que montar uma URL com `undefined` e receber um
    // 404 que ninguém consegue interpretar seis meses depois.
    if (!envelope.providerConversationId) {
      throw new Error(
        "zernio_no_conversation: envio livre exige a thread do provider; " +
          "abra a conversa com um template antes (a thread chega no webhook).",
      );
    }

    const url =
      `${creds.baseUrl}/v1/inbox/conversations/` +
      `${encodeURIComponent(envelope.providerConversationId)}/messages`;

    const body: Record<string, unknown> = {
      accountId: creds.accountId,
      ...(envelope.media ? attachmentFields(envelope) : { message: envelope.body ?? "" }),
      // ─── A CITAÇÃO ──────────────────────────────────────────────────────
      // `replyTo` recebe o id que a PLATAFORMA conhece — para WhatsApp, o
      // `wamid`. É o `external_id` da linha citada, nunca o `id` da nossa
      // tabela: o provider nunca viu o nosso. Só entra quando existe.
      ...(envelope.replyToExternalId ? { replyTo: envelope.replyToExternalId } : {}),
    };

    await envelope.beforeSend?.();
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      data?: { messageId?: string };
      error?: string;
      code?: string;
      platformError?: { code?: number | string } | null;
    } | null;

    if (!res.ok || json?.success === false) {
      // O `code` do provider entra na mensagem quando existe: é ele que
      // distingue "fora da janela" de "número bloqueado" de "conta suspensa", e
      // sem isso o operador vê só "falhou".
      const detalhe = json?.code ? `${json.code}: ${json.error ?? ""}` : (json?.error ?? res.statusText);
      // ─── DESACELERAR não é falhar ─────────────────────────────────────────
      //
      // Dois avisos de VELOCIDADE, e nenhum diz que a mensagem está errada —
      // por isso o código próprio, que o handler traduz em `queued` (e numa
      // nova tentativa) em vez de `failed` quando a mensagem é da pessoa ou do
      // agente; a que tem laço próprio (campanha, automação) segue `failed`,
      // com este texto, e o laço dela reconhece o 429 (`ehLimiteDeVelocidade`):
      //
      //   - 131056 da Meta ("pace to ~10/min per recipient", changelog 28/08).
      //     Chega como `code: "131056"` OU, na forma documentada do OpenAPI
      //     v1.370.0, como `code: "platform_api_error"` com `platformError.code:
      //     131056` e um `error` de texto livre. Ler só o primeiro deixava o
      //     segundo virar `failed`;
      //   - 429 do provedor (changelog 25/09): a conta foi limitada, e a
      //     especificação diz "No message was sent" — tentar de novo não
      //     duplica nada. O `Retry-After` vai carimbado (`[espera:Ns]`) para
      //     quem reagenda respeitar.
      const codigoDaPlataforma = String(json?.platformError?.code ?? "");
      if (
        res.status === 429 ||
        String(json?.code ?? "") === "131056" ||
        codigoDaPlataforma === "131056" ||
        `${detalhe}`.includes("131056")
      ) {
        const espera = res.status === 429 ? segundosDoRetryAfter(res.headers?.get("retry-after")) : null;
        throw new Error(`zernio_throttled: ${res.status} ${detalhe}${marcaDeEspera(espera)}`.trim());
      }
      // A recusa leva a natureza (`../falha-de-envio.ts`): um 4xx é a resposta
      // do provedor para ESTE conteúdo, e re-tentar o turno só a repetiria. O
      // texto não muda — é ele que a tela e a campanha leem. O limite de
      // velocidade da plataforma (130429) chega às vezes num 400 e não é
      // recusa do conteúdo: segue transitório.
      throw new FalhaDeEnvioDoCanal(
        `zernio_send_failed: ${res.status} ${detalhe}`.trim(),
        codigoDaPlataforma === "130429" ? "transitoria" : naturezaDoStatusHttp(res.status),
        res.status,
      );
    }

    // 201 ao abrir a conversa, 200 ao responder nela — os dois caminhos
    // devolvem a mesma forma, então quem lê não precisa saber qual foi.
    return { externalId: json?.data?.messageId ?? null };
  },

  /**
   * Manda uma definição aprovada — e, com ela, REABRE a janela de 24h.
   *
   * Vai por `POST /v1/inbox/conversations`, que é o endpoint de ABRIR conversa,
   * e não pelo de mandar mensagem numa thread. É de propósito: fora da janela a
   * thread antiga não aceita mais nada, e o provider trata "abrir com template"
   * como o caminho único de reentrada. Quando já existe conversa com o mesmo
   * destinatário, ele reaproveita em vez de duplicar (documentado no contrato
   * dele) — por isso `providerConversationId` não entra no corpo.
   *
   * `templateParams` é uma LISTA na ordem dos `{{n}}`, não um objeto: é assim
   * que a plataforma numera os valores, e mandar um mapa faria o segundo
   * parâmetro virar o primeiro na hora em que alguém renomeasse uma chave.
   */
  async sendTemplate(input: ChannelTenantScope & {
    beforeSend?: () => Promise<void>;
    sessionRef: string;
    to: string;
    name: string;
    language: string;
    values: Record<string, string>;
    contrato?: TemplateContract | null;
    /** `payload` dinâmico dos botões QUICK_REPLY do modelo (#5147); ignorado por este transporte. */
    buttonPayloads?: string[];
  }): Promise<{ externalId: string | null }> {
    const admin = createAdminClient();
    const creds = await resolveZernioCreds(admin, {
      organizationId: input.organizationId,
      accountId: input.sessionRef,
    });
    if (!creds) {
      throw new Error(
        "zernio_not_configured: nenhuma credencial para esta conta (nem na sessão, nem no ambiente).",
      );
    }

    // A ordem e o lugar de cada valor saem do CONTRATO conferido: cabeçalho,
    // corpo e sufixo de link numa lista plana; imagem trocada em `headerMedia`;
    // cupom em `templateButtonParams`. Sem contrato (modelo fora do espelho),
    // só as chaves numéricas, em ordem numérica — ver `parametros-do-modelo.ts`.
    const { templateParams: params, headerMedia, templateButtonParams } = parametrosDoParceiro(
      input.contrato ?? null,
      input.values,
    );

    await input.beforeSend?.();
    const res = await fetch(`${creds.baseUrl}/v1/inbox/conversations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accountId: creds.accountId,
        participantId: input.to,
        templateName: input.name,
        ...(input.language ? { templateLanguage: input.language } : {}),
        ...(params.length ? { templateParams: params } : {}),
        ...(headerMedia ? { headerMedia } : {}),
        ...(templateButtonParams ? { templateButtonParams } : {}),
      }),
    });

    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      data?: { messageId?: string };
      error?: string;
      code?: string;
      platformError?: { code?: number | string };
    } | null;

    if (!res.ok || json?.success === false) {
      const detalhe = json?.code ? `${json.code}: ${json.error ?? ""}` : (json?.error ?? res.statusText);
      // O código da PLATAFORMA (131050, 132015…) vai marcado no texto: é ele que
      // diz se a falha é desta pessoa ou do número inteiro, e quem lê a falha
      // (a campanha) decide por ele — `codigoDaPlataforma` em `erro-da-plataforma.ts`.
      const plataforma =
        json?.platformError?.code !== undefined ? ` [plataforma:${json.platformError.code}]` : "";
      throw new Error(`zernio_template_failed: ${res.status} ${detalhe}${plataforma}`.trim());
    }

    return { externalId: json?.data?.messageId ?? null };
  },

  /**
   * Baixa o anexo que o cliente mandou.
   *
   * No WhatsApp a URL é endpoint AUTENTICADO da API do provedor: buscá-la sem o
   * Bearer devolve 401, e a plataforma descarta a mídia depois de um tempo,
   * quando passa a devolver 400. Nas outras redes é link direto de CDN, que não
   * pede chave. Por isso a chave vai só para a rota de mídia do provedor.
   */
  async fetchInboundMedia(input: ChannelTenantScope & {
    sessionRef: string;
    url: string;
    hintMime?: string | null;
  }): Promise<FetchedMedia> {
    const admin = createAdminClient();
    const creds = await resolveZernioCreds(admin, {
      organizationId: input.organizationId,
      accountId: input.sessionRef,
    });
    if (!creds) throw new Error("zernio_not_configured: sem credencial para baixar a mídia.");

    // A URL do anexo vem do payload e pode ser de outro host (CDN), então aqui
    // não dá para remontá-la sobre uma base fixa como no irmão WAHA. Vale o par
    // que o repo já usa em `lib/automation/actions/call-webhook.ts`: o textual
    // recusa de graça o que dá (esquema, http em produção, faixa privada) e o
    // outro paga o DNS e julga o IP resolvido, que é o endereço da conexão.
    assertSafeOutboundUrl(input.url);
    const anunciada = new URL(input.url);
    const enderecos = await assertDestinoResolvidoSeguro(anunciada.hostname);

    const daApiDoProvedor = anunciada.origin === new URL(creds.baseUrl).origin;
    const endereco = daApiDoProvedor
      ? enderecoDaMidiaDoProvedor(anunciada, creds.baseUrl, input.sessionRef)
      : input.url;
    if (!endereco) throw new Error("zernio_media_untrusted_url");

    const signal = AbortSignal.timeout(MEDIA_TIMEOUT_MS);
    let res = await fetchNoEnderecoConferido(
      endereco,
      { ...(daApiDoProvedor ? zernioMediaFetchInit(creds.apiKey) : {}), signal },
      enderecos,
    );
    const desvio = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (desvio) {
      // Um desvio só, conferido como o primeiro endereço e sem a chave — a
      // mesma regra do download de mídia do SMS (`lib/channels/sms/twilio.ts`).
      const destino = new URL(desvio, endereco);
      assertSafeOutboundUrl(destino.toString());
      const enderecosDoDestino = await assertDestinoResolvidoSeguro(destino.hostname);
      await res.body?.cancel().catch(() => undefined);
      res = await fetchNoEnderecoConferido(destino, { signal }, enderecosDoDestino);
    }
    if (!res.ok) {
      // 400 costuma ser mídia já descartada pela plataforma, e 401 credencial —
      // desfechos diferentes, e o status no erro é o que distingue os dois para
      // quem for investigar depois.
      throw new Error(`zernio_media_failed: ${res.status} ${res.statusText}`.trim());
    }

    const buffer = await lerMidiaComTeto(res);
    // O `content-type` da resposta manda sobre a dica do webhook: é o que o
    // arquivo REALMENTE é, e é ele que vai no `contentType` do upload.
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || input.hintMime || "application/octet-stream";
    return { buffer, mime };
  },

  /**
   * Pergunta ao provedor se a conta ainda está de pé.
   *
   * ─── Por que este método faltava, e o que isso custava ─────────────────────
   *
   * Só o canal por QR o implementava. O cron de saúde faz
   * `if (!adapter.checkHealth) continue` — então a sessão oficial era PULADA,
   * sem log e sem contador, e `channel_sessions.status` só era escrito no
   * momento de conectar. Resultado: chave revogada, número suspenso ou webhook
   * sem assinatura viravam silêncio absoluto, para sempre, com a tela dizendo
   * "conectado". O canal avisava dos eventos que o provedor empurra
   * (`account.disconnected`, `number.suspended`); cego mesmo ele era para a
   * falha CALADA, que é justamente a que ninguém percebe.
   *
   * ─── Perguntar pela CONTA não responde pela LINHA ──────────────────────────
   *
   * A primeira versão varria `GET /v1/accounts` e dava WORKING quando a conta
   * aparecia na lista. Isso responde "a chave presta e a conta existe" — e a
   * pergunta do cron é outra: "dá para enviar por este número AGORA?". As duas
   * divergem no caso que mais importa, e a própria doc do provedor o nomeia:
   * *"The OAuth token can be perfectly valid while Meta refuses to serve the
   * phone-number object (for example after a phone-side coexistence
   * disconnect), so `tokenStatus` alone is not a liveness signal for
   * WhatsApp."* Alguém desliga o aparelho do lado de lá, a conta segue na
   * lista, e o CRM diz "conectado" para um número que não entrega mais nada.
   *
   * `GET /v1/accounts/{id}/health` sonda o elo com a Meta na hora do pedido
   * (`checkedAt` é sempre o agora, nunca cache). MEDIDO contra a API desta
   * instalação, não lido da doc — que é a regra que o comentário anterior já
   * seguia, e o motivo de ele registrar que o endpoint por id respondia 405 ao
   * GET quando foi escrito. Hoje responde 200:
   *
   *   status: "healthy"
   *   platformConnection: {"status":"connected","phoneStatus":"CONNECTED","metaError":null}
   *
   * ─── Os desfechos, e por que `unknown` não vira queda ──────────────────────
   *
   *   401/403        → a chave foi recusada. FAILED: a credencial existe e não
   *                    vale mais — a falha calada que se procura.
   *   404            → a conta sumiu do lado de lá. STOPPED. (O caminho existe:
   *                    foi medido respondendo 200, então 404 aqui é sobre a
   *                    CONTA, não sobre a rota.)
   *   `disconnected` → a Meta recusou servir o objeto do número (Graph 100/33).
   *                    FAILED, com o código dela no detalhe: é o que distingue
   *                    "desligaram o aparelho" de "a chave venceu", e sem isso
   *                    o operador lê "falhou" e não sabe o que fazer.
   *   `unknown`      → a sonda não concluiu (timeout, erro transitório da Meta).
   *                    A doc é explícita: *"not evidence either way"*. Então
   *                    `reachable: false` e status NENHUM — o mesmo tratamento
   *                    de uma oscilação de rede, que `julgarQueda` já absorve
   *                    exigindo DUAS observações ruins seguidas. Traduzir
   *                    "não sei" para "caiu" faria um soluço da Meta abrir aviso
   *                    crítico, e aviso que grita à toa ensina a ignorar aviso.
   *   sem o campo    → conta que não é WhatsApp, ou provedor que ainda não
   *                    publicou a sonda. Cai no `status` geral em vez de falhar:
   *                    campo ausente é ausência de informação, não más notícias.
   *   qualquer outro → NÃO sabemos. `reachable: false`, sem status.
   *
   * ─── De pé, mas não inteiro (27/10/2026) ───────────────────────────────────
   *
   * Dois campos que a sonda traz e que esta leitura ignorava — e com eles
   * ignorados, o número aparecia `WORKING` nos dois casos:
   *
   *   `platformConnection.inboundWebhookSubscribed: false`
   *                  → a Meta diz que o provedor não assina o webhook de
   *                    mensagens deste número: ele ENVIA e não RECEBE. `null` é
   *                    "a Meta não informou" — não é evidência: não abre aviso e
   *                    também não fecha o que está aberto (`defeitosSemMedida`).
   *   `messagingRestriction` (na RAIZ — medido nesta instalação: `null` quando
   *                    não há nada) → a plataforma recusou envio deste número
   *                    com 131042 (pagamento), 131031 (conta bloqueada) ou 368
   *                    (política). É observado nos envios, não sondado: atrasa
   *                    uma mensagem em cada direção, e some quando uma mensagem
   *                    volta a ser entregue.
   *
   * Os dois seguem `WORKING`, com o defeito no `detail` (`DETALHE_NAO_RECEBE`,
   * `PREFIXO_ENVIO_RESTRITO`): barrar o envio seria pior, e quem avisa é a regra
   * de `../health.ts`. O porquê inteiro está em `../defeito-do-numero.ts`.
   */
  async checkHealth(
    input: ChannelTenantScope & { sessionRef: string },
  ): Promise<ChannelHealth> {
    const admin = createAdminClient();
    const creds = await resolveZernioCreds(admin, {
      organizationId: input.organizationId,
      accountId: input.sessionRef,
    });
    if (!creds) return { reachable: false, status: null, detail: "sem_credencial_para_a_sessao" };

    let res: Response;
    try {
      // Teto de espera: sem ele, um provedor que pendura a conexão pendura o
      // cron junto, e a varredura de saúde deixa de rodar para TODAS as sessões.
      res = await fetch(
        `${creds.baseUrl}/v1/accounts/${encodeURIComponent(creds.accountId)}/health`,
        {
          headers: { Authorization: `Bearer ${creds.apiKey}` },
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : "erro_desconhecido";
      return { reachable: false, status: null, detail: detail.slice(0, 200) };
    }

    if (res.status === 401 || res.status === 403) {
      return { reachable: true, status: "FAILED", detail: null };
    }
    if (res.status === 404) {
      return { reachable: true, status: "STOPPED", detail: null };
    }
    if (!res.ok) {
      return { reachable: false, status: null, detail: `provedor_respondeu_${res.status}` };
    }

    const json = (await res.json().catch(() => null)) as {
      status?: string;
      platformConnection?: {
        status?: string;
        phoneStatus?: string | null;
        metaError?: { code?: number; subcode?: number; message?: string } | null;
        inboundWebhookSubscribed?: boolean | null;
      } | null;
      messagingRestriction?: { code?: number | null; subcode?: number | null } | null;
    } | null;

    const elo = json?.platformConnection;

    // De pé, mas não inteiro: o detalhe diz o quê, e o status continua WORKING.
    // Não receber vem antes: é o defeito que ninguém vê — o envio segue saindo.
    const restricao = json?.messagingRestriction;
    const restricaoCodigo =
      restricao && typeof restricao === "object"
        ? (restricao.code ?? restricao.subcode ?? "desconhecido")
        : null;
    const dePe = (): ChannelHealth => {
      if (elo?.inboundWebhookSubscribed === false) {
        return { reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE };
      }
      if (restricaoCodigo !== null) {
        return { reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}${restricaoCodigo}` };
      }
      // Sem defeito à vista não é número inteiro: só `true` descarta o defeito de
      // recebimento, e só a chave presente (mesmo `null`) descarta a restrição.
      const defeitosSemMedida = [
        ...(elo?.inboundWebhookSubscribed === true ? [] : (["nao_recebe"] as const)),
        ...(restricao === undefined ? (["envio_restrito"] as const) : []),
      ];
      return {
        reachable: true,
        status: "WORKING",
        detail: null,
        ...(defeitosSemMedida.length > 0 ? { defeitosSemMedida } : {}),
      };
    };

    if (elo?.status === "disconnected") {
      const e = elo.metaError;
      // O código da Meta no detalhe, NUNCA a mensagem crua inteira: ela é longa
      // e às vezes carrega identificadores que não têm por que entrar num aviso.
      const detail = e?.code ? `meta_${e.code}${e.subcode ? `_${e.subcode}` : ""}` : "meta_recusou_o_numero";
      return { reachable: true, status: "FAILED", detail };
    }
    if (elo?.status === "unknown") {
      return { reachable: false, status: null, detail: "sonda_do_elo_meta_inconclusiva" };
    }
    if (elo?.status === "connected") return dePe();

    // Sem `platformConnection`: decide pelo veredito geral da conta.
    return json?.status === "error"
      ? { reachable: true, status: "FAILED", detail: "conta_em_erro" }
      : dePe();
  },

  /** Gestão das definições aprovadas — ver `../zernio/templates.ts`. */
  templates: zernioTemplateOps,

  /** Venda reportada à Meta pela ponte do provedor — ver `../zernio/conversoes.ts`. */
  reportConversion: zernioReportConversion,

  codes: {
    notConfigured: "zernio_not_configured",
    sendFailed: "zernio_error",
    unknownError: "zernio_unknown",
    // O pedido de DESACELERAR (131056 da plataforma, 429 do provedor). Código
    // próprio porque o desfecho é outro — ver o ramo de `send` acima.
    throttled: "zernio_throttled",
  },
};
