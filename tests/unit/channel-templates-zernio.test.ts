import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Gestão das definições aprovadas — a metade que faltava.
 *
 * O repo até aqui só ESPELHAVA templates: para criar um, o operador tinha que
 * sair do CRM e entrar no painel da plataforma. Este módulo escreve.
 *
 * Os contratos abaixo foram MEDIDOS contra a API real antes de o código
 * existir, e dois deles só apareceram porque o teste foi real e não com mock:
 *
 *  1. A API DEVOLVE `type` em maiúscula (`"BODY"`) e só ACEITA em minúscula:
 *     `400 Invalid discriminator value. Expected 'header' | 'body' | …`
 *     Sem normalizar, o ciclo ler → editar → gravar falha SEMPRE.
 *  2. Um template recém-criado nasce `PENDING` e a Meta recusa editá-lo:
 *     `400 Message templates can only be edited if they have been rejected.`
 *     A regra é dela; o código propaga em vez de replicar.
 *
 * Na v2 (openapi-v2 lido em 11/12/2026): `/v2/channels/whatsapp/{conta}/templates`,
 * lista em páginas por cursor, e editar/apagar pelo id da Meta de cada variante
 * de idioma — não mais pelo nome.
 */

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const credsRef: { current: unknown } = { current: null };
vi.mock("@/lib/channels/zernio/credentials", () => ({
  resolveZernioCreds: async () => credsRef.current,
  zernioCredsFromEnv: () => credsRef.current,
}));

import { zernioTemplateOps } from "@/lib/channels/zernio/templates";
import { capabilitiesOf } from "@/lib/channels/capabilities";

const CREDS = {
  accountId: "acc_1",
  apiKey: "sk_test",
  baseUrl: "https://zernio.com/api",
  source: "session" as const,
};

/**
 * A organização atravessa o seam de canal desde a issue #236: `sessionRef` é
 * identificador do PROVIDER e não identifica linha sozinho.
 */
const ORG = "00000000-0000-4000-8000-000000000236";

const responde = (payload: unknown, ok = true, status = 200) =>
  fetchMock.mockResolvedValueOnce({ ok, status, statusText: "x", json: async () => payload });

/** Uma página da lista da v2. */
const pagina = (data: unknown[], nextCursor: string | null = null) =>
  responde({ data, pagination: { nextCursor, hasMore: nextCursor !== null } });

/** A recusa no corpo único da v2. */
const recusa = (status: number, code: string, message: string) =>
  responde({ error: { code, message, type: "invalid_request_error" } }, false, status);

const ultima = () => ({
  url: String(fetchMock.mock.calls.at(-1)?.[0] ?? ""),
  init: (fetchMock.mock.calls.at(-1)?.[1] ?? {}) as {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  },
});
const chamada = (i: number) => ({
  url: String(fetchMock.mock.calls[i]?.[0] ?? ""),
  init: (fetchMock.mock.calls[i]?.[1] ?? {}) as { method?: string; body?: string },
});
const corpo = () => JSON.parse(ultima().init.body ?? "{}") as Record<string, unknown>;

beforeEach(() => {
  fetchMock.mockReset();
  credsRef.current = CREDS;
});

describe("capability", () => {
  it("o canal declara que SABE gerir definições — é o que a tela pergunta", () => {
    expect(capabilitiesOf("zernio").canManageTemplates).toBe(true);
  });

  it("o canal por QR declara que NÃO — não há WABA por trás", () => {
    expect(capabilitiesOf("waha").canManageTemplates).toBe(false);
  });

  it("é distinta de requiresTemplates: exigir template e poder criá-lo são coisas diferentes", () => {
    const qr = capabilitiesOf("waha");
    expect(qr.requiresTemplates).toBe(false);
    expect(qr.canManageTemplates).toBe(false);
    // O par que prova a independência: exige template E deixa criar.
    const bsp = capabilitiesOf("zernio");
    expect(bsp.requiresTemplates).toBe(true);
    expect(bsp.canManageTemplates).toBe(true);
  });
});

describe("list", () => {
  it("traduz para o vocabulário neutro, sem inventar campos", async () => {
    pagina([
      {
        id: "hsm_1",
        name: "cuenta_activa",
        language: "es",
        status: "APPROVED",
        category: "UTILITY",
        parameterFormat: "named",
        components: [{ type: "BODY" }],
      },
    ]);
    const t = await zernioTemplateOps.list({ organizationId: ORG, sessionRef: "acc_1" });
    expect(ultima().url).toBe("https://api.zernio.com/v2/channels/whatsapp/acc_1/templates?limit=100");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ name: "cuenta_activa", language: "es", status: "APPROVED" });
    // A v2 escreve o formato em minúscula; o contrato compara com `NAMED`.
    expect(t[0]!.parameterFormat).toBe("NAMED");
  });

  it("segue o cursor até a última página — a v2 não devolve a lista inteira de uma vez", async () => {
    pagina([{ id: "1", name: "a", language: "es", status: "APPROVED" }], "c2");
    pagina([{ id: "2", name: "b", language: "es", status: "APPROVED" }]);
    const t = await zernioTemplateOps.list({ organizationId: ORG, sessionRef: "acc_1" });
    expect(t.map((x) => x.name)).toEqual(["a", "b"]);
    expect(ultima().url).toContain("cursor=c2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("status desconhecido NÃO explode — o vocabulário da plataforma é aberto", async () => {
    pagina([{ name: "x", language: "es", status: "ALGO_NOVO", components: [] }]);
    const t = await zernioTemplateOps.list({ organizationId: ORG, sessionRef: "acc_1" });
    expect(t[0]!.status).toBe("ALGO_NOVO");
  });

  it("resposta sem templates devolve lista vazia, não undefined", async () => {
    responde({});
    await expect(
      zernioTemplateOps.list({ organizationId: ORG, sessionRef: "acc_1" }),
    ).resolves.toEqual([]);
  });
});

describe("create — a assimetria maiúscula/minúscula", () => {
  it("normaliza o `type` dos components para minúscula na ESCRITA", async () => {
    responde({ name: "t", language: "es", status: "PENDING", components: [] });
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: {
        name: "t",
        language: "es",
        category: "UTILITY",
        components: [
          { type: "BODY", text: "oi" },
          { type: "FOOTER", text: "rodapé" },
        ],
      },
    });
    const comps = corpo().components as { type: string }[];
    expect(comps.map((c) => c.type)).toEqual(["body", "footer"]);
  });

  it("normaliza também o `format` do cabeçalho — a v2 o discrimina em minúscula", async () => {
    responde({});
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: {
        name: "t",
        language: "es",
        category: "MARKETING",
        components: [
          { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://cdn.x/p.jpg"] } },
          { type: "BODY", text: "oi" },
        ],
      },
    });
    expect((corpo().components as Record<string, unknown>[])[0]).toEqual({
      type: "header",
      format: "image",
      example: { header_handle: ["https://cdn.x/p.jpg"] },
    });
  });

  it("preserva TODO o resto do component — só os discriminadores são tocados", async () => {
    responde({});
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: {
        name: "t",
        language: "es",
        category: "UTILITY",
        components: [{ type: "BODY", text: "oi {{1}}", example: { body_text: [["M"]] } }],
      },
    });
    expect((corpo().components as Record<string, unknown>[])[0]).toEqual({
      type: "body",
      text: "oi {{1}}",
      example: { body_text: [["M"]] },
    });
  });

  it("normaliza também o `type` dos BOTÕES — o discriminador se repete um nível abaixo", async () => {
    // O que a tela escreve (`montarComponents`): `QUICK_REPLY` em maiúscula.
    responde({});
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: {
        name: "t",
        language: "es",
        category: "UTILITY",
        components: [
          { type: "BODY", text: "oi" },
          {
            type: "BUTTONS",
            buttons: [
              { type: "QUICK_REPLY", text: "Sí, confirmo" },
              { type: "URL", text: "Ver", url: "https://x" },
            ],
          },
        ],
      },
    });
    expect((corpo().components as Record<string, unknown>[])[1]).toEqual({
      type: "buttons",
      buttons: [
        { type: "quick_reply", text: "Sí, confirmo" },
        { type: "url", text: "Ver", url: "https://x" },
      ],
    });
  });

  it("component sem `type` passa intacto em vez de quebrar", async () => {
    responde({});
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: { name: "t", language: "es", category: "UTILITY", components: [{ texto: "x" }, null] },
    });
    expect(corpo().components).toEqual([{ texto: "x" }, null]);
  });

  it("a conta vai no CAMINHO, com Idempotency-Key; o corpo leva nome, categoria e idioma", async () => {
    responde({});
    await zernioTemplateOps.create({
      organizationId: ORG,
      sessionRef: "acc_1",
      draft: { name: "t", language: "es", category: "MARKETING", components: [], parameterFormat: "NAMED" },
    });
    expect(ultima().url).toBe("https://api.zernio.com/v2/channels/whatsapp/acc_1/templates");
    expect(ultima().init.method).toBe("POST");
    expect(ultima().init.headers?.["Idempotency-Key"]).toBeTruthy();
    // `accountId` no corpo seria campo desconhecido — a v2 recusa.
    expect(corpo()).toEqual({
      name: "t",
      language: "es",
      category: "MARKETING",
      components: [],
      parameterFormat: "named",
    });
  });
});

describe("update e remove — pelo id da VARIANTE", () => {
  it("update acha o id pela dupla nome + idioma e edita por ele, com o `type` normalizado", async () => {
    pagina([{ id: "hsm_es", name: "t", language: "es", status: "REJECTED" }]);
    responde({ id: "hsm_es", status: "PENDING" });
    await zernioTemplateOps.update({
      organizationId: ORG,
      sessionRef: "acc_1",
      name: "t",
      language: "es",
      patch: { components: [{ type: "BODY", text: "novo" }] },
    });
    expect(chamada(0).url).toContain("name=t");
    expect(chamada(0).url).toContain("language=es");
    expect(ultima().url).toBe("https://api.zernio.com/v2/channels/whatsapp/acc_1/templates/hsm_es");
    expect(ultima().init.method).toBe("PATCH");
    expect(corpo()).toEqual({ components: [{ type: "body", text: "novo" }] });
  });

  it("remove apaga SÓ a variante do idioma pedido, pelo id dela", async () => {
    pagina([
      { id: "hsm_pt", name: "promo", language: "pt_BR", status: "APPROVED" },
      { id: "hsm_es", name: "promo", language: "es", status: "APPROVED" },
    ]);
    responde({ id: "hsm_es", deleted: true });
    await zernioTemplateOps.remove({
      organizationId: ORG,
      sessionRef: "acc_1",
      name: "promo",
      language: "es",
    });
    expect(ultima().init.method).toBe("DELETE");
    expect(ultima().url).toBe("https://api.zernio.com/v2/channels/whatsapp/acc_1/templates/hsm_es");
  });

  it("variante que não existe na conta falha com o motivo, sem apagar nem editar nada", async () => {
    pagina([{ id: "hsm_pt", name: "promo", language: "pt_BR", status: "APPROVED" }]);
    await expect(
      zernioTemplateOps.remove({ organizationId: ORG, sessionRef: "acc_1", name: "promo", language: "es" }),
    ).rejects.toThrow(/zernio_template_failed: 404 template_not_found/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("mudar a CATEGORIA falha aqui — a v2 não muda categoria de modelo existente", async () => {
    await expect(
      zernioTemplateOps.update({
        organizationId: ORG,
        sessionRef: "acc_1",
        name: "t",
        language: "es",
        patch: { category: "UTILITY" },
      }),
    ).rejects.toThrow(/category_immutable/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("erros da plataforma", () => {
  it("a regra 'só edita se foi rejeitado' chega ao chamador com o texto dela", async () => {
    pagina([{ id: "hsm_es", name: "t", language: "es", status: "PENDING" }]);
    recusa(400, "platform_api_error", "Message templates can only be edited if they have been rejected.");
    await expect(
      zernioTemplateOps.update({
        organizationId: ORG,
        sessionRef: "acc_1",
        name: "t",
        language: "es",
        patch: { components: [{ type: "BODY", text: "x" }] },
      }),
    ).rejects.toThrow(/can only be edited/);
  });

  it("o `code` entra na mensagem — é o que diz ao operador o que corrigir", async () => {
    recusa(409, "template_name_conflict", "nome já usado");
    await expect(
      zernioTemplateOps.create({
        organizationId: ORG,
        sessionRef: "acc_1",
        draft: { name: "t", language: "es", category: "UTILITY", components: [] },
      }),
    ).rejects.toThrow(/zernio_template_failed: 409 template_name_conflict: nome já usado/);
  });

  it("sem credencial falha nomeando o motivo, sem tocar a rede", async () => {
    credsRef.current = null;
    await expect(
      zernioTemplateOps.list({ organizationId: ORG, sessionRef: "acc_1" }),
    ).rejects.toThrow(/zernio_not_configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
