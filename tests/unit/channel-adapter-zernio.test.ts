import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Adapter do canal intermediado — o transporte.
 *
 * O contrato aqui não foi lido da doc: foi MEDIDO contra a API real antes de o
 * adapter existir. As formas abaixo são as respostas que ela devolveu:
 *
 *   POST /v1/inbox/conversations              → 201 { success, data:{ messageId, conversationId } }
 *   POST /v1/inbox/conversations/{id}/messages → 200 { success, data:{ messageId, conversationId } }
 *
 * Na v2 (openapi-v2 lido em 11/12/2026) os dois viraram um só:
 *
 *   POST /v2/messages  { conversationId, message }               → 200 { conversationId, messageId }
 *   POST /v2/messages  { accountId, to, template:{…components} } → 200 { conversationId, messageId }
 *
 * O `messageId` é um **wamid da Meta**, não um id do intermediário — mesmo
 * espaço de identificador do canal oficial, então o eco do webhook casa direto.
 *
 * O que se prova: que o adapter endereça pela THREAD e não pelo telefone (a
 * diferença que morde quem copia o adapter do canal oficial), que falha alto
 * quando não há thread, e que continua sendo só um tradutor de formato.
 */

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

/** O download de mídia: endereço, pedido e os IPs conferidos em que ele conecta. */
const downloadMock = vi.fn();
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (...args: unknown[]) => downloadMock(...args),
}));
const IP_DO_PROVEDOR = { address: "93.184.216.34", family: 4 };
vi.mock("node:dns/promises", () => {
  const lookup = async () => [IP_DO_PROVEDOR];
  return { lookup, default: { lookup } };
});

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const credsRef: { current: unknown } = { current: null };
vi.mock("@/lib/channels/zernio/credentials", () => ({
  resolveZernioCreds: async () => credsRef.current,
  zernioCredsFromEnv: () => credsRef.current,
}));

import { zernioAdapter } from "@/lib/channels/adapters/zernio";
import { deriveTemplateContract } from "@/lib/channels/meta/template-contract";
import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";

const CREDS = {
  accountId: "6a3572a15f7d1751ab117832",
  apiKey: "sk_test",
  baseUrl: "https://zernio.com/api",
  source: "session" as const,
};
const WAMID = "wamid.HBgMNTk1OTkxNzMzNjg1FQIAERgSNDBFOTkzMUMxMEY4RjVERDZFAA==";
const THREAD = "6a3580f68fcd5b3a5b946bf8";

/**
 * A organização atravessa o seam de canal desde a issue #236: `sessionRef` é
 * identificador do PROVIDER e não identifica linha sozinho.
 */
const ORG = "00000000-0000-4000-8000-000000000236";

function respondeOk(status = 200) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status,
    json: async () => ({ conversationId: THREAD, messageId: WAMID, messageIds: [WAMID] }),
  });
}

/** A recusa no corpo único da v2: `error.{code, message, retryable, details}`. */
function respondeErro(status: number, erro: Record<string, unknown>, headers?: Record<string, string>) {
  fetchMock.mockResolvedValueOnce({
    ok: false,
    status,
    statusText: "Bad Request",
    headers: new Headers(headers ?? {}),
    json: async () => ({ error: { type: "invalid_request_error", requestId: "req_1", ...erro } }),
  });
}

const ultimaChamada = () => ({
  url: String(fetchMock.mock.calls.at(-1)?.[0] ?? ""),
  init: (fetchMock.mock.calls.at(-1)?.[1] ?? {}) as { headers?: Record<string, string>; body?: string },
});
const corpo = () => JSON.parse(ultimaChamada().init.body ?? "{}") as Record<string, unknown>;

beforeEach(() => {
  fetchMock.mockReset();
  downloadMock.mockReset();
  credsRef.current = CREDS;
});

describe("resolveRecipient", () => {
  it("devolve o telefone em dígitos — é o participantId da API", () => {
    expect(
      zernioAdapter.resolveRecipient({
        isGroup: false,
        groupChatId: null,
        phoneNumber: "+595 (99) 173-3685",
        waIdentity: null,
      }),
    ).toBe("595991733685");
  });

  it("prefere o wa_identity de telefone quando existe", () => {
    expect(
      zernioAdapter.resolveRecipient({
        isGroup: false,
        groupChatId: null,
        phoneNumber: "000",
        waIdentity: "phone:+595991733685",
      }),
    ).toBe("595991733685");
  });

  it("grupo devolve null — a API de grupos é outro recurso, com id próprio", () => {
    expect(
      zernioAdapter.resolveRecipient({
        isGroup: true,
        groupChatId: "123@g.us",
        phoneNumber: null,
        waIdentity: null,
      }),
    ).toBeNull();
  });

  it("sem telefone devolve o id OPACO — dizer null é afirmar que não dá para falar com quem acabou de escrever", () => {
    // Medido em produção: contato do rollout novo (BSUID, sem telefone) fazia o
    // envio parar em `missing_phone_number`. Para este canal o telefone não
    // endereça nada — quem endereça é a thread.
    expect(
      zernioAdapter.resolveRecipient({
        isGroup: false,
        groupChatId: null,
        phoneNumber: null,
        waIdentity: "lid:PY.853283837822954",
      }),
    ).toBe("PY.853283837822954");
  });

  it("sem telefone E sem identidade devolve null — aí sim não há destinatário", () => {
    expect(
      zernioAdapter.resolveRecipient({
        isGroup: false,
        groupChatId: null,
        phoneNumber: null,
        waIdentity: null,
      }),
    ).toBeNull();
  });
});

describe("send — endereça pela THREAD, não pelo telefone", () => {
  it("manda a thread no corpo do POST /v2/messages — e SEM accountId, que a v2 recusa junto", async () => {
    respondeOk(200);
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "595991733685",
      providerConversationId: THREAD,
      kind: "text",
      body: "olá",
    });

    expect(ultimaChamada().url).toBe("https://api.zernio.com/v2/messages");
    expect(corpo()).toEqual({ conversationId: THREAD, message: "olá" });
    // O telefone NÃO endereça este envio — se aparecer no pedido, alguém copiou
    // o adapter do canal oficial sem ler a diferença.
    expect(ultimaChamada().init.body).not.toContain("595991733685");
  });

  it("autentica com Bearer", async () => {
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "595991733685",
      providerConversationId: THREAD,
      kind: "text",
      body: "x",
    });
    expect(ultimaChamada().init.headers?.Authorization).toBe("Bearer sk_test");
  });

  it("leva Idempotency-Key NOVA a cada envio — a v2 recusa o envio sem ela", async () => {
    respondeOk();
    respondeOk();
    const envelope = {
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "595991733685",
      providerConversationId: THREAD,
      kind: "text" as const,
      body: "x",
    };
    await zernioAdapter.send(envelope);
    const primeira = ultimaChamada().init.headers?.["Idempotency-Key"];
    await zernioAdapter.send(envelope);
    const segunda = ultimaChamada().init.headers?.["Idempotency-Key"];
    expect(primeira).toMatch(/^[0-9a-f-]{36}$/);
    // Nova, e não derivada da mensagem: a mesma chave devolveria a PRIMEIRA
    // resposta — uma recusa guardada repetiria a recusa velha na nova tentativa.
    expect(segunda).not.toBe(primeira);
  });

  it("com ZERNIO_API_BASE_URL (homologação, dublê), a v2 segue o override em /v2", async () => {
    credsRef.current = { ...CREDS, baseUrl: "http://127.0.0.1:4010/" };
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "text",
      body: "x",
    });
    expect(ultimaChamada().url).toBe("http://127.0.0.1:4010/v2/messages");
  });

  it("devolve o wamid como externalId", async () => {
    respondeOk();
    const r = await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "text",
      body: "x",
    });
    expect(r.externalId).toBe(WAMID);
  });

  it("aceita 201 tanto quanto 200 — abrir conversa e responder devolvem códigos diferentes", async () => {
    respondeOk(201);
    const r = await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "text",
      body: "x",
    });
    expect(r.externalId).toBe(WAMID);
  });

  it("SEM thread lança com motivo nomeado, em vez de montar URL com undefined", async () => {
    await expect(
      zernioAdapter.send({
        organizationId: ORG,
        sessionRef: CREDS.accountId,
        to: "595991733685",
        kind: "text",
        body: "x",
      }),
    ).rejects.toThrow(/zernio_no_conversation/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sem credencial LANÇA — um `sent` sem id diria enviado para o que nunca saiu", async () => {
    credsRef.current = null;
    await expect(
      zernioAdapter.send({
        organizationId: ORG,
        sessionRef: "x",
        to: "y",
        providerConversationId: THREAD,
        kind: "text",
        body: "z",
      }),
    ).rejects.toThrow(/zernio_not_configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("isConfigured é SEMPRE true — a credencial vive na sessão, e isto é síncrono", async () => {
    // Medido em produção: olhar só o env respondia "não configurado" para toda
    // instalação que conectou pela tela, e o handler gravava `queued` sem nunca
    // chamar `send`. A mensagem ficava parada, sem erro, com o canal ligado.
    credsRef.current = null;
    expect(zernioAdapter.isConfigured()).toBe(true);
    credsRef.current = CREDS;
    expect(zernioAdapter.isConfigured()).toBe(true);
  });
});

describe("send — mídia", () => {
  const media = { url: "https://s/x.jpg", mime: "image/jpeg", filename: "x.jpg", caption: "olha" };

  it("imagem vira attachmentType image com a legenda em message", async () => {
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "image",
      media,
    });
    expect(corpo()).toMatchObject({
      attachmentType: "image",
      attachmentUrl: media.url,
      attachmentName: "x.jpg",
      message: "olha",
    });
  });

  it("áudio pede voiceNote — sem a flag chega como anexo de música", async () => {
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "audio",
      media: { ...media, mime: "audio/ogg", filename: "a.ogg", caption: null },
    });
    expect(corpo()).toMatchObject({ attachmentType: "audio", voiceNote: true });
  });

  it("áudio com legenda NÃO manda message — a bolha de voz não leva legenda (#3266)", async () => {
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "audio",
      media: { ...media, mime: "audio/ogg", filename: "a.ogg", caption: "olha" },
    });
    expect(corpo()).toMatchObject({ attachmentType: "audio", voiceNote: true });
    expect(corpo()).not.toHaveProperty("message");
  });

  it("documento cai em file, não em image", async () => {
    respondeOk();
    await zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "document",
      media: { ...media, mime: "application/pdf", filename: "d.pdf", caption: null },
    });
    expect(corpo().attachmentType).toBe("file");
  });
});

describe("erros", () => {
  const envio = () =>
    zernioAdapter.send({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5959",
      providerConversationId: THREAD,
      kind: "text",
      body: "x",
    });

  it("erro do provider carrega o CODE — é o que distingue fora-da-janela de bloqueado", async () => {
    respondeErro(400, { code: "platform_limitation", message: "24h window closed" });
    await expect(envio()).rejects.toThrow(/zernio_send_failed: 400 platform_limitation: 24h window closed/);
  });

  it("a recusa da Meta, que na v2 mora em error.details, vai marcada como [plataforma:NNN]", async () => {
    respondeErro(400, {
      code: "platform_api_error",
      message: "Re-engagement message",
      details: { platformError: { code: 131047, message: "Re-engagement message" } },
    });
    await expect(envio()).rejects.toThrow(/\[plataforma:131047\]/);
  });

  it("429 do provedor vira zernio_throttled, com a espera do Retry-After carimbada", async () => {
    respondeErro(429, { code: "rate_limited", message: "Too many requests" }, { "retry-after": "30" });
    await expect(envio()).rejects.toThrow(/^zernio_throttled: 429 rate_limited: Too many requests \[espera:30s\]$/);
  });

  it("131056 da Meta (em error.details) também é desacelerar, não falhar", async () => {
    respondeErro(400, {
      code: "platform_api_error",
      message: "pair rate limit",
      details: { platformError: { code: 131056 } },
    });
    await expect(envio()).rejects.toThrow(/^zernio_throttled: 400/);
  });

  it("retryable:true faz a recusa ser transitória — é a v2 dizendo que tentar de novo pode dar certo", async () => {
    const { naturezaDaFalhaDeEnvio } = await import("@/lib/channels/falha-de-envio");
    respondeErro(409, { code: "idempotency_conflict", message: "in flight", retryable: true });
    const erro = await envio().catch((e: unknown) => e);
    expect(naturezaDaFalhaDeEnvio(erro).natureza).toBe("transitoria");

    respondeErro(400, { code: "invalid_field_value", message: "bad", retryable: false });
    const definitivo = await envio().catch((e: unknown) => e);
    expect(naturezaDaFalhaDeEnvio(definitivo).natureza).toBe("permanente");
  });
});

describe("sendTemplate — o contrato conferido decide onde cada valor vai", () => {
  // v2 (openapi-v2, 11/12/2026): `template.components` na forma de ENVIO da
  // plataforma. Antes da v1 ganhar o contrato, só as chaves numéricas do corpo
  // saíam: a imagem trocada e o valor do cabeçalho se perdiam sem aviso.
  const contrato = deriveTemplateContract({
    name: "oferta_cafeteira",
    language: "pt_BR",
    parameter_format: "POSITIONAL",
    components: [
      { type: "HEADER", format: "IMAGE" },
      { type: "BODY", text: "Olá {{1}}, sua {{2}}" },
      { type: "BUTTONS", buttons: [{ type: "URL", text: "Ver", url: "https://loja.exemplo.com.br/{{1}}" }] },
    ] as never,
  });

  it("abre pelo POST /v2/messages com accountId + to em E.164 e os components na ordem do contrato", async () => {
    respondeOk(201);
    await zernioAdapter.sendTemplate!({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5511900000710",
      name: "oferta_cafeteira",
      language: "pt_BR",
      values: { "button0:1": "cafeteira", "2": "encomenda", "1": "Ana", "header:1": "https://cdn.x/p.jpg" },
      contrato,
    });
    expect(ultimaChamada().url).toBe("https://api.zernio.com/v2/messages");
    expect(corpo()).toEqual({
      accountId: CREDS.accountId,
      to: "+5511900000710",
      template: {
        name: "oferta_cafeteira",
        language: "pt_BR",
        components: [
          { type: "header", parameters: [{ type: "image", image: { link: "https://cdn.x/p.jpg" } }] },
          {
            type: "body",
            parameters: [
              { type: "text", text: "Ana" },
              { type: "text", text: "encomenda" },
            ],
          },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "cafeteira" }] },
        ],
      },
    });
    expect(ultimaChamada().init.headers?.["Idempotency-Key"]).toBeTruthy();
  });

  it("sem link da imagem, o cabeçalho fica de fora — o parceiro manda a amostra aprovada", async () => {
    respondeOk();
    await zernioAdapter.sendTemplate!({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5511900000710",
      name: "oferta_cafeteira",
      language: "pt_BR",
      values: { "1": "Ana", "2": "encomenda", "button0:1": "cafeteira" },
      contrato,
    });
    const componentes = (corpo().template as { components: Array<{ type: string }> }).components;
    expect(componentes.map((c) => c.type)).toEqual(["body", "button"]);
  });

  it("devolve o wamid da raiz da resposta como externalId", async () => {
    respondeOk();
    const r = await zernioAdapter.sendTemplate!({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      to: "5511900000710",
      name: "oferta_cafeteira",
      language: "pt_BR",
      values: { "1": "Ana", "2": "x", "button0:1": "y" },
      contrato,
    });
    expect(r.externalId).toBe(WAMID);
  });

  it("a recusa carrega o código da plataforma marcado — é ele que diz se a campanha para", async () => {
    respondeErro(400, {
      code: "platform_api_error",
      message: "Template paused",
      details: { platformError: { code: 132015, message: "Template paused" } },
    });
    await expect(
      zernioAdapter.sendTemplate!({
        organizationId: ORG,
        sessionRef: CREDS.accountId,
        to: "5511900000710",
        name: "oferta_cafeteira",
        language: "pt_BR",
        values: { "1": "Ana", "2": "x", "button0:1": "cafeteira" },
        contrato,
      }),
    ).rejects.toThrow(/\[plataforma:132015\]/);
  });
});

describe("códigos que o handler grava", () => {
  it("nomeiam o canal, para o operador saber qual falhou", () => {
    expect(zernioAdapter.codes).toEqual({
      notConfigured: "zernio_not_configured",
      sendFailed: "zernio_error",
      unknownError: "zernio_unknown",
      // O pedido de DESACELERAR do canal (131056, 429). Código próprio porque o
      // desfecho é outro: `queued` e nova tentativa, não `failed`.
      throttled: "zernio_throttled",
    });
  });
});

/**
 * A MÍDIA RECEBIDA NÃO PODE LEVAR A CREDENCIAL PARA ONDE O PAYLOAD MANDAR.
 *
 * `fetchInboundMedia` busca o anexo pela URL que veio no payload do webhook, e
 * manda a API key do tenant no `Authorization`. Sem guarda, isso é pior que o
 * SSRF comum: além de fazer o servidor bater num endereço interno
 * (`169.254.169.254` é o metadado de nuvem), ele ENTREGA a credencial ao host
 * que o payload escolheu.
 *
 * O irmão WAHA remonta o endereço sobre a própria base. Aqui não dá para fixar
 * a base (fora do WhatsApp a mídia é link direto de CDN), então vale o par que o
 * repo já usa em `lib/automation/actions/call-webhook.ts`, e a chave só vai para
 * a rota de mídia do provedor.
 *
 * O que estes casos guardam é COMPORTAMENTO, não a presença do import: o
 * critério é `fetch` NÃO ter sido chamado. Um guard que lance depois do fetch
 * deixaria a credencial sair na mesma e ainda assim "passaria" num teste que
 * só checasse a exceção.
 */
describe("fetchInboundMedia não busca onde o payload mandar", () => {
  const PROIBIDAS = [
    ["metadado de nuvem", "http://169.254.169.254/latest/meta-data/"],
    ["loopback", "http://127.0.0.1:9000/interno"],
    ["localhost por nome", "http://localhost:3000/interno"],
    ["rede privada", "http://10.0.0.5/interno"],
    ["literal IPv6", "http://[::1]:9000/interno"],
    ["esquema que não é http(s)", "file:///etc/passwd"],
  ] as const;

  for (const [rotulo, url] of PROIBIDAS) {
    it(`recusa ${rotulo} — e sem chamar fetch`, async () => {
      credsRef.current = CREDS;
      downloadMock.mockClear();
      await expect(
        zernioAdapter.fetchInboundMedia!({ organizationId: ORG, sessionRef: CREDS.accountId, url }),
      ).rejects.toThrow();
      expect(
        downloadMock,
        "a credencial não pode sair: o guard tem de barrar ANTES do fetch",
      ).not.toHaveBeenCalled();
    });
  }

  it("deixa passar uma URL pública do provedor (guarda de vacuidade)", async () => {
    // Sem este caso, um guard que recusasse TUDO deixaria os de cima verdes e
    // quebraria a feature em silêncio.
    credsRef.current = CREDS;
    downloadMock.mockClear();
    downloadMock.mockResolvedValueOnce(
      new Response(new ArrayBuffer(4), { headers: { "content-type": "image/png" } }),
    );
    const r = await zernioAdapter.fetchInboundMedia!({
      organizationId: ORG,
      sessionRef: CREDS.accountId,
      url: "https://zernio.com/api/v1/whatsapp/media/abc123",
    });
    expect(r.mime).toBe("image/png");
    expect(downloadMock).toHaveBeenCalledTimes(1);
  });

  const baixar = (url: string) => {
    credsRef.current = CREDS;
    return zernioAdapter.fetchInboundMedia!({ organizationId: ORG, sessionRef: CREDS.accountId, url });
  };
  const ultimoDownload = () => {
    const [url, init, enderecos] = downloadMock.mock.calls.at(-1)!;
    return { url: String(url), init: init as RequestInit, enderecos };
  };
  const imagem = () => new Response(new ArrayBuffer(4), { headers: { "content-type": "image/png" } });

  const MIDIA = "https://zernio.com/api/v1/whatsapp/media/abc123";

  it("a mídia do WhatsApp sai com a chave e com a conta do próprio canal", async () => {
    downloadMock.mockImplementation(async () => imagem());
    for (const query of ["", `?accountId=${CREDS.accountId}`, "?accountId=outra&x=1#y"]) {
      await baixar(MIDIA + query);
      expect(ultimoDownload().url).toBe(`${MIDIA}?accountId=${CREDS.accountId}`);
      expect(ultimoDownload().init.headers).toEqual({ Authorization: "Bearer sk_test" });
      expect(ultimoDownload().enderecos).toEqual([IP_DO_PROVEDOR]);
    }
  });

  it("link direto sai como veio e sem a chave", async () => {
    downloadMock.mockImplementation(async () => imagem());
    // IP literal público: não depende de DNS na máquina do teste.
    await baixar("https://1.1.1.1/foto.png?assinatura=1");
    expect(ultimoDownload().url).toBe("https://1.1.1.1/foto.png?assinatura=1");
    expect(ultimoDownload().init.headers).toBeUndefined();
  });

  it.each([
    "/api/v1/exemplo",
    "/api/v1/whatsapp/media/",
    "/api/v1/whatsapp/media/abc/exemplo",
    "/api/v1/whatsapp/media/../exemplo",
    "/api/v1/whatsapp/media/abc%2fexemplo",
    "/api/v1/exemplo?x=/api/v1/whatsapp/media/abc",
    "/outra/api/v1/whatsapp/media/abc",
  ])("na API do provedor, só a rota de mídia: %s", async (caminho) => {
    await expect(baixar(`https://zernio.com${caminho}`)).rejects.toThrow("zernio_media_untrusted_url");
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it("arquivo acima do teto é recusado, declarado ou não", async () => {
    const grande = (headers: Record<string, string>, bytes = 1) =>
      new Response(new ArrayBuffer(bytes), { headers });
    downloadMock.mockResolvedValueOnce(grande({ "content-length": String(MAX_MEDIA_BYTES + 1) }));
    await expect(baixar(MIDIA)).rejects.toThrow(MediaTooLargeError);
    downloadMock.mockResolvedValueOnce(grande({}, MAX_MEDIA_BYTES + 1));
    await expect(baixar(MIDIA)).rejects.toThrow(MediaTooLargeError);
  });

  it("um desvio é conferido e seguido sem a chave", async () => {
    downloadMock.mockReset();
    const desvio = (location: string) => new Response(null, { status: 302, headers: { location } });
    downloadMock.mockResolvedValueOnce(desvio("https://1.1.1.1/foto.png")).mockResolvedValueOnce(imagem());
    expect((await baixar("https://zernio.com/api/v1/whatsapp/media/abc123")).mime).toBe("image/png");
    expect(ultimoDownload()).toMatchObject({
      url: "https://1.1.1.1/foto.png",
      enderecos: [{ address: "1.1.1.1", family: 4 }],
    });
    expect(ultimoDownload().init.headers).toBeUndefined();

    downloadMock.mockReset();
    downloadMock.mockResolvedValueOnce(desvio("http://10.0.0.5/interno"));
    await expect(baixar("https://zernio.com/api/v1/whatsapp/media/abc123")).rejects.toThrow();
    expect(downloadMock).toHaveBeenCalledTimes(1);
  });
});
