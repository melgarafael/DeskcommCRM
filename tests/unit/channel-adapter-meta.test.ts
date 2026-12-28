import { afterEach, describe, expect, it, vi } from "vitest";

import { getAdapter } from "@/lib/channels";
import { resolveMetaCreds } from "@/lib/channels/meta/credentials";
import { createAdminClient } from "@/lib/supabase/admin";

/** O download da mídia: DNS e conexão dublados, a saída cai no `fetch` do caso. */
vi.mock("node:dns/promises", () => {
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  return { lookup, default: { lookup } };
});
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (url: string | URL, init: RequestInit) => fetch(String(url), init),
}));

/**
 * O adapter resolve a credencial POR SESSÃO (banco) com o env como fallback. Sem
 * mockar o admin client, o `fetch` stubado captura a query do Supabase em vez da
 * chamada à Graph API — foi assim que estes testes vermelharam quando a resolução
 * por sessão entrou, e o vermelho foi correto.
 */
/**
 * O estado do "banco" que a resolução por sessão enxerga.
 *
 * - `token`   → instalação de uma organização só (quem conectou pela tela);
 * - `porOrg`  → busca filtrada por organização (#236): a chave é
 *               `organization_id|phone_number_id`, e cada tenant tem o SEU
 *               cifrado e o SEU token;
 * - `erro`    → falha de consulta (PGRST116 etc.);
 * - `decifravel: false` → a decifra devolve null (GUC da chave ausente).
 */
const sessaoNoBanco: {
  token: string | null;
  porOrg: Record<string, { cifrado: string; token: string }> | null;
  erro: { code?: string; message?: string } | null;
  decifravel: boolean;
  waba: string | null;
  colunas: string[];
} = { token: null, porOrg: null, erro: null, decifravel: true, waba: null, colunas: [] };

/**
 * Cadeia ENCADEÁVEL, não de um nível só.
 *
 * A resolução por sessão filtra `organization_id` E o identificador E
 * `archived_at is null` (issue #236 / migration 0165), então um stub em que
 * `eq()` já devolve `maybeSingle` deixa de casar com o código real — e um mock
 * que não casa com o código testa o mock. Aqui qualquer combinação de
 * `.eq()/.is()` volta para o mesmo objeto e o terminal é `maybeSingle`.
 */
function cadeia(filtros: Record<string, unknown>): Record<string, unknown> {
  const alvo: Record<string, unknown> = {
    maybeSingle: async () => {
      if (sessaoNoBanco.erro) return { data: null, error: sessaoNoBanco.erro };
      const chave = `${filtros.organization_id ?? ""}|${filtros.meta_phone_number_id ?? ""}`;
      const daOrg = sessaoNoBanco.porOrg?.[chave];
      const cifrado = sessaoNoBanco.porOrg
        ? (daOrg?.cifrado ?? null)
        : sessaoNoBanco.token
          ? "\\xdeadbeef"
          : null;
      return {
        data: cifrado
          ? {
              meta_phone_number_id: "sessao-pn",
              meta_token_encrypted: cifrado,
              meta_waba_id: sessaoNoBanco.waba,
            }
          : null,
        error: null,
      };
    },
  };
  alvo.select = (colunas?: string) => {
    sessaoNoBanco.colunas.push(String(colunas ?? ""));
    return alvo;
  };
  alvo.eq = (col: string, val: unknown) => {
    filtros[col] = val;
    return alvo;
  };
  alvo.is = () => alvo;
  return alvo;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => cadeia({}),
    rpc: async (nome: string, args: { ciphertext?: string }) => {
      if (nome !== "fn_decrypt_oauth" || !sessaoNoBanco.decifravel) {
        return { data: null, error: null };
      }
      const cifrado = String(args?.ciphertext ?? "");
      const daOrg = Object.values(sessaoNoBanco.porOrg ?? {}).find((s) => s.cifrado === cifrado);
      return {
        data: daOrg?.token ?? (sessaoNoBanco.porOrg ? null : sessaoNoBanco.token),
        error: null,
      };
    },
  }),
}));

const a = () => getAdapter("meta_cloud");

/**
 * A organização atravessa o seam de canal desde a issue #236: `sessionRef` é
 * identificador do PROVIDER e não identifica linha sozinho.
 */
const ORG = "00000000-0000-4000-8000-000000000236";

/** O número do `.env` de `configurar()`: a reserva do env só vale para ele. */
const NUMERO_DO_ENV = "1103328999528818";

function configurar() {
  vi.stubEnv("META_PHONE_NUMBER_ID", "1103328999528818");
  vi.stubEnv("META_SYSTEM_USER_TOKEN", "tok");
  // Versão DIFERENTE do default de propósito: com o mesmo número do default, o
  // teste passaria mesmo se o adapter ignorasse a variável e falasse a versão
  // do código — era o que acontecia antes de a versão ter um lugar só.
  vi.stubEnv("META_GRAPH_VERSION", "v19.0");
}

function stubFetch(resposta: unknown, ok = true) {
  const spy = vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 400,
    json: async () => resposta,
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  sessaoNoBanco.token = null;
  sessaoNoBanco.porOrg = null;
  sessaoNoBanco.erro = null;
  sessaoNoBanco.decifravel = true;
  sessaoNoBanco.waba = null;
  sessaoNoBanco.colunas = [];
});

describe("adapter meta_cloud — endereçamento", () => {
  it("telefone vira E.164 em DÍGITOS, sem + e sem sufixo", () => {
    // `@c.us` é do outro canal. Um `+` sobrevivente vira (#131009) na Meta.
    expect(a().resolveRecipient({
      isGroup: false, groupChatId: null, phoneNumber: "+55 (31) 99896-6398", waIdentity: null,
    })).toBe("5531998966398");
  });

  it("grupo devolve null — a API de grupos não faz parte deste seam", () => {
    expect(a().resolveRecipient({
      isGroup: true, groupChatId: "123@g.us", phoneNumber: "+5531999998888", waIdentity: null,
    })).toBeNull();
  });

  it("sem telefone devolve null — não há `lid` neste canal", () => {
    expect(a().resolveRecipient({
      isGroup: false, groupChatId: null, phoneNumber: null, waIdentity: "lid:12345",
    })).toBeNull();
  });
});

describe("adapter meta_cloud — configuração", () => {
  it("isConfigured é SEMPRE true — a credencial pode viver na sessão, e isto é síncrono", () => {
    // O contrato anterior ("sem env → false") travava em `queued` toda
    // instalação que conectou o número pela TELA: o pre-check respondia "não
    // configurado" para um canal conectado e funcionando (issue #674). Quem
    // decide é o `send`, que consulta o banco — o mesmo desenho do zernio.
    vi.stubEnv("META_PHONE_NUMBER_ID", "");
    vi.stubEnv("META_SYSTEM_USER_TOKEN", "");
    expect(a().isConfigured()).toBe(true);
    configurar();
    expect(a().isConfigured()).toBe(true);
  });

  it("sem credencial NENHUMA o envio LANÇA meta_not_configured — e nada vai à rede", async () => {
    // `{externalId: null}` faria o handler gravar `sent` sem id — "enviado"
    // para algo que nunca saiu. O prefixo é o que o handler traduz para
    // `queued` com motivo.
    vi.stubEnv("META_PHONE_NUMBER_ID", "");
    vi.stubEnv("META_SYSTEM_USER_TOKEN", "");
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "x", to: "5531999", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_not_configured/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("os códigos carregam o nome do provider — por isso vivem no adapter", () => {
    expect(a().codes.notConfigured).toContain("meta");
    expect(a().codes.sendFailed).toContain("meta");
  });
});

describe("adapter meta_cloud — envio", () => {
  it("texto vai como type:text e o phone_number_id entra na URL, não no corpo", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.T" }] });
    const r = await a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531998966398", kind: "text", body: "oi" });

    expect(r).toEqual({ externalId: "wamid.T" });
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toContain("/v19.0/1103328999528818/messages");
    const corpo = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(corpo).toMatchObject({ messaging_product: "whatsapp", to: "5531998966398", type: "text" });
    expect(corpo).not.toHaveProperty("session");
  });

  it("áudio leva voice:true — sem isso vira anexo de música, não nota de voz", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.A" }] });
    await a().send({
      organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531998966398", kind: "audio",
      media: { url: "https://x/a.ogg", mime: "audio/ogg" },
    });
    const corpo = JSON.parse(spy.mock.calls[0]![1].body as string) as {
      type: string; audio: { link: string; voice: boolean };
    };
    expect(corpo.type).toBe("audio");
    expect(corpo.audio.voice).toBe(true);
  });

  it("imagem leva caption; documento leva filename", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.I" }] });
    await a().send({
      organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "image",
      media: { url: "https://x/a.jpg", mime: "image/jpeg", caption: "olha" },
    });
    expect(JSON.parse(spy.mock.calls[0]![1].body as string).image).toEqual({
      link: "https://x/a.jpg", caption: "olha",
    });

    const spy2 = stubFetch({ messages: [{ id: "wamid.D" }] });
    await a().send({
      organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "document",
      media: { url: "https://x/a.pdf", mime: "application/pdf", filename: "contrato.pdf" },
    });
    expect(JSON.parse(spy2.mock.calls[0]![1].body as string).document).toMatchObject({
      filename: "contrato.pdf",
    });
  });

  it("erro da Meta lança com o `details`, que diz QUAL parâmetro divergiu", async () => {
    configurar();
    stubFetch(
      {
        error: {
          code: 131009,
          message: "Parameter value is not valid",
          error_data: { details: "to: número em formato inválido" },
        },
      },
      false,
    );
    await expect(
      a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "+5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/131009.*formato inválido/);
  });

  it("contato vai como type:contacts com formatted_name e wa_id", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.C" }] });
    const r = await a().send({
      organizationId: "org-1",
      sessionRef: NUMERO_DO_ENV,
      to: "5531998966398",
      kind: "contact",
      contact: {
        fullName: "Maria Silva",
        phoneNumber: "+5511999887766",
        whatsappId: "5511999887766",
        vcard: "BEGIN:VCARD…",
      },
    });

    expect(r).toEqual({ externalId: "wamid.C" });
    const corpo = JSON.parse(spy.mock.calls[0]![1].body as string) as {
      type: string;
      contacts: Array<{ name: { formatted_name: string }; phones: Array<{ wa_id: string }> }>;
    };
    expect(corpo.type).toBe("contacts");
    expect(corpo.contacts[0]?.name.formatted_name).toBe("Maria Silva");
    expect(corpo.contacts[0]?.phones[0]?.wa_id).toBe("5511999887766");
  });

  it("resposta sem id devolve externalId null, sem estourar", async () => {
    configurar();
    stubFetch({ messages: [] });
    const r = await a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "text", body: "oi" });
    expect(r).toEqual({ externalId: null });
  });
});

describe("adapter meta_cloud — citação (#4880)", () => {
  /**
   * O defeito medido na issue: o handler grava a citação (`replyToExternalId` no
   * envelope, `reply_to_message_id` na linha) e este adapter descartava o campo
   * — a mensagem chegava solta no canal oficial. O `wamid` citado JÁ é o id
   * externo do canal; o adapter não prefixa nem reformata.
   */
  it("com replyToExternalId o corpo leva context.message_id, irmão de type/to", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.NOVA" }] });
    const r = await a().send({
      organizationId: ORG,
      sessionRef: NUMERO_DO_ENV,
      to: "5531998966398",
      kind: "text",
      body: "o link está aqui",
      replyToExternalId: "wamid.HBgMNTUzMTk5ODk2NjM5OBUCABIYFj",
    });

    expect(r).toEqual({ externalId: "wamid.NOVA" });
    const corpo = JSON.parse(spy.mock.calls[0]![1].body as string) as {
      messaging_product?: unknown;
      to?: unknown;
      type?: unknown;
      context?: { message_id?: unknown };
      text?: { body?: unknown };
    };
    // A citação não substitui nem reordena o que já ia no corpo.
    expect(corpo).toMatchObject({
      messaging_product: "whatsapp",
      to: "5531998966398",
      type: "text",
      text: { body: "o link está aqui" },
    });
    // E vem INTEIRA: prefixo ou normalização aqui quebraria a citação na Meta.
    expect(corpo.context).toEqual({ message_id: "wamid.HBgMNTUzMTk5ODk2NjM5OBUCABIYFj" });
  });

  it("a citação também vale para mídia — o contexto é do envelope, não do texto", async () => {
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.M" }] });
    await a().send({
      organizationId: ORG,
      sessionRef: NUMERO_DO_ENV,
      to: "5531",
      kind: "image",
      media: { url: "https://x/a.jpg", mime: "image/jpeg" },
      replyToExternalId: "wamid.CITADA",
    });
    const corpo = JSON.parse(spy.mock.calls[0]![1].body as string) as {
      type?: unknown;
      image?: unknown;
      context?: unknown;
    };
    expect(corpo).toMatchObject({ type: "image", image: { link: "https://x/a.jpg" } });
    expect(corpo.context).toEqual({ message_id: "wamid.CITADA" });
  });

  it("sem o campo, a chave context NÃO existe no corpo — nem vazia", async () => {
    // `context: {}` não é "sem citação": é corpo inválido para a Graph. A
    // ausência da CHAVE é o contrato, e `toHaveProperty` é o que distingue
    // ausente de `undefined`/vazio.
    configurar();
    const spy = stubFetch({ messages: [{ id: "wamid.S" }] });
    await a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "text", body: "oi" });

    const corpo = JSON.parse(spy.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(corpo).not.toHaveProperty("context");
    expect(Object.keys(corpo).sort()).toEqual(["messaging_product", "recipient_type", "text", "to", "type"]);
  });

  it("id em branco ou null é o mesmo que não citar — o envio sai, solto", async () => {
    configurar();
    for (const replyToExternalId of [null, "", "   "]) {
      const spy = stubFetch({ messages: [{ id: "wamid.V" }] });
      const r = await a().send({
        organizationId: ORG,
        sessionRef: NUMERO_DO_ENV,
        to: "5531",
        kind: "text",
        body: "oi",
        replyToExternalId,
      });
      expect(r).toEqual({ externalId: "wamid.V" });
      expect(JSON.parse(spy.mock.calls[0]![1].body as string)).not.toHaveProperty("context");
    }
  });
});

describe("adapter meta_cloud — mídia recebida", () => {
  it("resolve o media_id na Graph e baixa os bytes com a credencial da sessão", async () => {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    const bytes = new Uint8Array([79, 103, 103, 83]);
    const spy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          id: "987654321",
          url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=987654321",
          mime_type: "audio/ogg; codecs=opus",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-type": "audio/ogg" }),
        body: new Response(bytes).body,
      });
    vi.stubGlobal("fetch", spy);

    const media = await a().fetchInboundMedia!({
      organizationId: ORG,
      sessionRef: "sessao-pn",
      url: "meta-media:987654321",
      hintMime: "audio/ogg; codecs=opus",
    });

    expect([...media.buffer]).toEqual([79, 103, 103, 83]);
    expect(media.mime).toBe("audio/ogg");
    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      "https://graph.facebook.com/v19.0/987654321",
      "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=987654321",
    ]);
    for (const [, init] of spy.mock.calls) {
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer token-da-sessao",
      );
    }
  });

  /** Responde o lookup da Graph e, em seguida, as respostas do download. */
  function baixarCom(...respostas: Response[]) {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    const spy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    spy.mockResolvedValueOnce(Response.json({ id: "1", url: "https://lookaside.fbsbx.com/a" }));
    for (const r of respostas) spy.mockResolvedValueOnce(r);
    vi.stubGlobal("fetch", spy);
    const pedido = a().fetchInboundMedia!({
      organizationId: ORG,
      sessionRef: "sessao-pn",
      url: "meta-media:1",
      hintMime: "image/jpeg",
    });
    return { spy, pedido };
  }
  const desvio = (location: string) => new Response(null, { status: 302, headers: { location } });

  it("redirecionamento para fora dos hosts de mídia da Meta não é buscado", async () => {
    const { spy, pedido } = baixarCom(desvio("https://interno.exemplo.test/x"), new Response("nunca"));
    await expect(pedido).rejects.toThrow(/host de mídia inesperado/);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("redirecionamento entre hosts da Meta é seguido, e a chave fica na origem anunciada", async () => {
    const { spy, pedido } = baixarCom(desvio("https://scontent.fbcdn.net/b"), new Response("foto"));
    expect((await pedido).buffer.toString()).toBe("foto");
    expect(new Headers(spy.mock.calls[1]![1]?.headers).get("authorization")).toBe("Bearer token-da-sessao");
    expect(new Headers(spy.mock.calls[2]![1]?.headers).get("authorization")).toBeNull();
  });

  it("arquivo acima do teto de mídia é recusado", async () => {
    const { pedido } = baixarCom(new Response("x", { headers: { "content-length": "52428801" } }));
    await expect(pedido).rejects.toThrow(/media exceeds/);
  });
});

describe("credencial por sessão — o que destrava multi-tenant", () => {
  it("com token na SESSÃO, o env deixa de valer", async () => {
    // Ordem sessão-primeiro: um env esquecido não pode silenciar o que foi
    // configurado pela tela, senão o operador não entende por que nada mudou.
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    const spy = stubFetch({ messages: [{ id: "wamid.S" }] });

    await a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" });

    const [, init] = spy.mock.calls[0]!;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-da-sessao");
  });

  it("sem token na sessão DO NÚMERO DO ENV, cai no env — instalação de número único segue funcionando", async () => {
    configurar();
    sessaoNoBanco.token = null;
    const spy = stubFetch({ messages: [{ id: "wamid.E" }] });

    await a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "text", body: "oi" });

    const [url, init] = spy.mock.calls[0]!;
    expect(String(url)).toContain("/1103328999528818/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("sem token numa sessão de OUTRO número, a reserva do env não vale: meta_not_configured", async () => {
    // O env traz o phoneNumberId DELE. Devolvê-lo aqui faria esta sessão falar
    // pelo número e pelo token do `.env`. Para ver morder: volte `resolveMetaCreds`
    // a `?? metaCredsFromEnv()`.
    configurar();
    sessaoNoBanco.token = null;
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "outro-numero", to: "5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_not_configured/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("token ilegível numa sessão de OUTRO número, com env válido: nenhuma chamada sai", async () => {
    configurar();
    sessaoNoBanco.token = "cifrado-existe";
    sessaoNoBanco.decifravel = false;
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "outro-numero", to: "5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_not_configured/);
    await a().signalTyping!({
      organizationId: ORG, sessionRef: "outro-numero", recipient: "5531", inboundExternalId: "wamid.IN",
    });
    expect(await a().checkHealth!({ organizationId: ORG, sessionRef: "outro-numero" })).toEqual({
      reachable: false, status: null, detail: "sem_credencial_para_a_sessao",
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("resolveMetaCreds — a reserva do env vale só para o número dela", () => {
  it("outro phoneNumberId sem token → null", async () => {
    configurar();
    sessaoNoBanco.token = null;
    expect(await resolveMetaCreds(createAdminClient(), { organizationId: ORG, phoneNumberId: "outro-numero" }))
      .toBeNull();
  });

  it("o phoneNumberId do env sem token → a credencial do env", async () => {
    configurar();
    sessaoNoBanco.token = null;
    expect(
      await resolveMetaCreds(createAdminClient(), { organizationId: ORG, phoneNumberId: NUMERO_DO_ENV }),
    ).toMatchObject({ phoneNumberId: NUMERO_DO_ENV, token: "tok", source: "env" });
  });

  it("lookup sem número (caminho legado sem sessão oficial) → a credencial do env", async () => {
    configurar();
    sessaoNoBanco.token = null;
    expect(await resolveMetaCreds(createAdminClient(), { organizationId: ORG, phoneNumberId: "" }))
      .toMatchObject({ phoneNumberId: NUMERO_DO_ENV, source: "env" });
  });

  it("sessão com token legível → a credencial dela, mesmo com env preenchido", async () => {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    expect(await resolveMetaCreds(createAdminClient(), { organizationId: ORG, phoneNumberId: "sessao-pn" }))
      .toMatchObject({ phoneNumberId: "sessao-pn", token: "token-da-sessao", source: "session" });
  });
});

describe("elegibilidade é do `send` — os desfechos da #674", () => {
  it("sessão válida SEM ambiente: o envio sai, com o token da sessão", async () => {
    sessaoNoBanco.token = "token-da-sessao";
    const spy = stubFetch({ messages: [{ id: "wamid.S" }] });

    const r = await a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" });

    expect(r).toEqual({ externalId: "wamid.S" });
    const [url, init] = spy.mock.calls[0]!;
    expect(String(url)).toContain("/sessao-pn/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-da-sessao");
  });

  it("sessão AUSENTE e sem ambiente: lança meta_not_configured", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_not_configured/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("falha de CONSULTA fecha a ação com o código — não cai no env", async () => {
    // O env está VÁLIDO de propósito: erro de resolução tem de fechar a ação e
    // abrir a informação (#236), nunca virar caminho feliz de outra conta.
    configurar();
    sessaoNoBanco.erro = { code: "PGRST116", message: "duas linhas casaram" };
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_creds_lookup_failed/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("decifragem que falha, sem env: meta_not_configured (não vira `sent` sem id)", async () => {
    sessaoNoBanco.token = "cifrado-existe";
    sessaoNoBanco.decifravel = false;
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" }),
    ).rejects.toThrow(/meta_not_configured/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("duas organizações: cada envio sai com o token do SEU tenant", async () => {
    const OUTRA = "00000000-0000-4000-8000-0000000000bb";
    sessaoNoBanco.porOrg = {
      [`${ORG}|pn-a`]: { cifrado: "\\xaa", token: "tok-A" },
      [`${OUTRA}|pn-b`]: { cifrado: "\\xbb", token: "tok-B" },
    };
    const spy = stubFetch({ messages: [{ id: "wamid.X" }] });

    await a().send({ organizationId: ORG, sessionRef: "pn-a", to: "5531", kind: "text", body: "oi" });
    await a().send({ organizationId: OUTRA, sessionRef: "pn-b", to: "5531", kind: "text", body: "oi" });

    const auth = spy.mock.calls.map((c) => (c[1].headers as Record<string, string>).Authorization);
    expect(auth).toEqual(["Bearer tok-A", "Bearer tok-B"]);
  });
});

describe("adapter meta_cloud — digitando", () => {
  const SINAL = {
    organizationId: ORG,
    sessionRef: NUMERO_DO_ENV,
    recipient: "5531998966398",
    inboundExternalId: "wamid.RECEBIDA",
  };

  it("marca a mensagem recebida como lida COM o indicador, no phone_number_id da URL", async () => {
    // Na Graph o "digitando" não existe sozinho: é `status: read` da mensagem
    // que se está respondendo, com `typing_indicator` no mesmo corpo.
    configurar();
    const spy = stubFetch({ success: true });
    await a().signalTyping!(SINAL);

    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toContain("/v19.0/1103328999528818/messages");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.RECEBIDA",
      typing_indicator: { type: "text" },
    });
  });

  it("sem mensagem do cliente para responder é no-op — nada vai à rede", async () => {
    configurar();
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(a().signalTyping!({ ...SINAL, inboundExternalId: null })).resolves.toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it("sem credencial é no-op, não erro — o indicador é decoração", async () => {
    vi.stubEnv("META_PHONE_NUMBER_ID", "");
    vi.stubEnv("META_SYSTEM_USER_TOKEN", "");
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(a().signalTyping!(SINAL)).resolves.toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it("recusa da Graph LANÇA com o código — quem engole é quem chama", async () => {
    configurar();
    stubFetch({ error: { code: 131009, message: "Parameter value is not valid" } }, false);
    await expect(a().signalTyping!(SINAL)).rejects.toThrow(/meta_131009/);
  });

  it("duas organizações: cada sinal sai com o token do SEU tenant", async () => {
    const OUTRA = "00000000-0000-4000-8000-0000000000bb";
    sessaoNoBanco.porOrg = {
      [`${ORG}|pn-a`]: { cifrado: "\\xaa", token: "tok-A" },
      [`${OUTRA}|pn-b`]: { cifrado: "\\xbb", token: "tok-B" },
    };
    const spy = stubFetch({ success: true });

    await a().signalTyping!({ ...SINAL, organizationId: ORG, sessionRef: "pn-a" });
    await a().signalTyping!({ ...SINAL, organizationId: OUTRA, sessionRef: "pn-b" });

    const auth = spy.mock.calls.map((c) => (c[1].headers as Record<string, string>).Authorization);
    expect(auth).toEqual(["Bearer tok-A", "Bearer tok-B"]);
  });

  it("usa o token da SESSÃO quando ele existe, como o envio", async () => {
    configurar();
    sessaoNoBanco.token = "tok-da-sessao";
    const spy = stubFetch({ success: true });
    await a().signalTyping!(SINAL);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toContain("/sessao-pn/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-da-sessao");
  });
});

describe("messaging_account_id da conta de mensagens (#7110)", () => {
  function corpoDaMensagem(spy: ReturnType<typeof stubFetch>, chamada = 0) {
    return JSON.parse(spy.mock.calls[chamada]![1].body as string) as Record<string, unknown>;
  }

  it("a busca da credencial inclui meta_waba_id — sem a coluna, o campo nunca sai", async () => {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    sessaoNoBanco.waba = "123456789012345";
    const spy = stubFetch({ messages: [{ id: "wamid.T" }] });

    await a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" });

    expect(sessaoNoBanco.colunas.join(" ")).toContain("meta_waba_id");
    expect(corpoDaMensagem(spy).messaging_account_id).toBe("123456789012345");
  });

  it("texto e mídia levam a conta da sessão; reação também", async () => {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";
    sessaoNoBanco.waba = "123456789012345";
    const spy = stubFetch({ messages: [{ id: "wamid.T" }] });

    await a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" });
    expect(corpoDaMensagem(spy).messaging_account_id).toBe("123456789012345");

    await a().sendReaction!({
      organizationId: ORG, sessionRef: "sessao-pn", recipient: "5531",
      externalId: "wamid.X", emoji: "👍",
    });
    expect(corpoDaMensagem(spy, 1).messaging_account_id).toBe("123456789012345");
  });

  it("credencial do ambiente não tem conta: o campo NÃO é enviado (compatibilidade legada)", async () => {
    configurar();
    sessaoNoBanco.token = null;
    const spy = stubFetch({ messages: [{ id: "wamid.E" }] });

    await a().send({ organizationId: ORG, sessionRef: NUMERO_DO_ENV, to: "5531", kind: "text", body: "oi" });

    expect(corpoDaMensagem(spy)).not.toHaveProperty("messaging_account_id");
  });

  it("meta_waba_id ausente ou não numérico não vira messaging_account_id", async () => {
    configurar();
    sessaoNoBanco.token = "token-da-sessao";

    for (const waba of [null, "", "conta-antiga", "123abc"]) {
      sessaoNoBanco.waba = waba;
      const spy = stubFetch({ messages: [{ id: "wamid.T" }] });
      await a().send({ organizationId: ORG, sessionRef: "sessao-pn", to: "5531", kind: "text", body: "oi" });
      expect(corpoDaMensagem(spy)).not.toHaveProperty("messaging_account_id");
    }
  });
});
