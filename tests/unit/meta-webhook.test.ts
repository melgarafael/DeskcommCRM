import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  parseMetaWebhook,
  verificationChallenge,
  verifyMetaSignature,
} from "@/lib/channels/meta/webhook";

import { createAdminClient } from "@/lib/supabase/admin";
import { metaSessaoDoStatus, metaSessaoUnicaDoStatus } from "@/lib/channels/meta/session";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

it("resolve o status de B na conta do token A sem misturar empresas", async () => {
  const registros = [
    { id: "sessao-A", organization_id: "org-A", provider: "meta_cloud", meta_waba_id: "waba-A", meta_phone_number_id: "num-A" },
    { id: "sessao-vizinha", organization_id: "org-vizinha", provider: "meta_cloud", meta_waba_id: "waba-A", meta_phone_number_id: "num-B" },
    { id: "sessao-B", organization_id: "org-A", provider: "meta_cloud", meta_waba_id: "waba-A", meta_phone_number_id: "num-B" },
  ];
  const filtros = new Map<string, string>();
  const query = {
    select: () => query,
    eq: (coluna: string, valor: string) => { filtros.set(coluna, valor); return query; },
    is: () => query,
    maybeSingle: async () => ({
      data: registros.find((linha) => [...filtros].every(([coluna, valor]) => Reflect.get(linha, coluna) === valor)) ?? null,
      error: null,
    }),
  };
  vi.mocked(createAdminClient).mockReturnValue({ from: () => query } as never);
  await expect(metaSessaoDoStatus("org-A", "num-B", "waba-A")).resolves.toBe("sessao-B");
  await expect(metaSessaoDoStatus("org-A", "num-B", "waba-errada")).resolves.toBeNull();
});

it("num status sem número, só usa a mensagem se for única nas sessões ativas da conta", async () => {
  const filtrarSessoes = vi.fn();
  const filtrarMensagens = vi.fn();
  const filtrarSessaoArquivada = vi.fn();
  const restringirIds = vi.fn();
  let mensagens = [{ channel_session_id: "sessao-B" }];
  const sessoes = {
    select: () => sessoes,
    eq: (campo: string, valor: string) => { filtrarSessoes(campo, valor); return sessoes; },
    is: async (campo: string, valor: null) => {
      filtrarSessaoArquivada(campo, valor);
      return { data: [{ id: "sessao-A" }, { id: "sessao-B" }], error: null };
    },
  };
  const consulta = {
    select: () => consulta,
    eq: (campo: string, valor: string) => { filtrarMensagens(campo, valor); return consulta; },
    in: (campo: string, ids: string[]) => { restringirIds(campo, ids); return consulta; },
    limit: async (quantidade: number) => ({ data: mensagens.slice(0, quantidade), error: null }),
  };
  vi.mocked(createAdminClient).mockReturnValue({ from: (t: string) => t === "messages" ? consulta : sessoes } as never);

  await expect(metaSessaoUnicaDoStatus("org-A", "waba-A", "wamid.fixture")).resolves.toBe("sessao-B");
  expect(filtrarSessoes).toHaveBeenCalledWith("organization_id", "org-A");
  expect(filtrarSessoes).toHaveBeenCalledWith("meta_waba_id", "waba-A");
  expect(filtrarSessaoArquivada).toHaveBeenCalledWith("archived_at", null);
  expect(filtrarMensagens).toHaveBeenCalledWith("organization_id", "org-A");
  expect(filtrarMensagens).toHaveBeenCalledWith("direction", "outbound");
  expect(restringirIds).toHaveBeenCalledWith("channel_session_id", ["sessao-A", "sessao-B"]);

  mensagens = [...mensagens, { channel_session_id: "sessao-A" }];
  await expect(metaSessaoUnicaDoStatus("org-A", "waba-A", "wamid.fixture")).resolves.toBeNull();
});

const SECRET = "app-secret-de-teste";
const sign = (body: string) =>
  `sha256=${createHmac("sha256", SECRET).update(body, "utf8").digest("hex")}`;

describe("verifyMetaSignature", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account" });

  it("aceita a assinatura correta", () => {
    expect(verifyMetaSignature(body, sign(body), SECRET)).toBe(true);
  });

  it("recusa corpo adulterado — é a razão de o HMAC existir", () => {
    expect(verifyMetaSignature(body + " ", sign(body), SECRET)).toBe(false);
  });

  it("recusa quando o prefixo NÃO é sha256 (o WAHA usa sha512 — não reaproveite)", () => {
    const hex = createHmac("sha256", SECRET).update(body).digest("hex");
    expect(verifyMetaSignature(body, `sha512=${hex}`, SECRET)).toBe(false);
  });

  it("recusa hex sem o prefixo — a Meta SEMPRE manda `sha256=`", () => {
    const hex = createHmac("sha256", SECRET).update(body).digest("hex");
    expect(verifyMetaSignature(body, hex, SECRET)).toBe(false);
  });

  it("assinatura de tamanho errado devolve false, não estoura", () => {
    // timingSafeEqual lança quando os buffers têm tamanhos diferentes; sem o
    // guard isso viraria 500 e a Meta re-entregaria o payload em loop.
    expect(() => verifyMetaSignature(body, "sha256=abcd", SECRET)).not.toThrow();
    expect(verifyMetaSignature(body, "sha256=abcd", SECRET)).toBe(false);
  });

  it("sem header e sem segredo = false (fail-closed)", () => {
    expect(verifyMetaSignature(body, null, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, sign(body), "")).toBe(false);
  });
});

describe("verificationChallenge", () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);

  it("devolve o challenge quando mode e token batem", () => {
    const c = verificationChallenge(
      q({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "1234" }),
      "tok",
    );
    expect(c).toBe("1234");
  });

  it("token errado devolve null (o handler responde 403)", () => {
    expect(
      verificationChallenge(
        q({ "hub.mode": "subscribe", "hub.verify_token": "errado", "hub.challenge": "1234" }),
        "tok",
      ),
    ).toBeNull();
  });

  it("mode diferente de subscribe devolve null", () => {
    expect(
      verificationChallenge(
        q({ "hub.mode": "unsubscribe", "hub.verify_token": "tok", "hub.challenge": "1234" }),
        "tok",
      ),
    ).toBeNull();
  });

  it("verify token vazio no servidor NUNCA aceita — senão qualquer um verifica", () => {
    expect(
      verificationChallenge(
        q({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1234" }),
        "",
      ),
    ).toBeNull();
  });
});

describe("parseMetaWebhook", () => {
  it("extrai mudança de status de template — o evento que a Fase 3a persegue", () => {
    const eventos = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "2434045433735175",
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "APPROVED",
                message_template_id: "1",
                message_template_name: "pedido_confirmado",
                message_template_language: "pt_BR",
              },
            },
          ],
        },
      ],
    });
    expect(eventos).toEqual([
      {
        kind: "template_status",
        wabaId: "2434045433735175",
        templateName: "pedido_confirmado",
        templateLanguage: "pt_BR",
        event: "APPROVED",
        reason: null,
      },
    ]);
  });

  it("cartão de contato inbound vira type contact + sharedContact", () => {
    const [e] = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba1",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "1103328999528818" },
                contacts: [{ wa_id: "5531998966398", profile: { name: "Cliente" } }],
                messages: [
                  {
                    id: "wamid.C",
                    from: "5531998966398",
                    timestamp: "1700000000",
                    type: "contacts",
                    contacts: [
                      {
                        name: { formatted_name: "Maria Silva", first_name: "Maria", last_name: "Silva" },
                        phones: [{ phone: "+5511999887766", wa_id: "5511999887766", type: "CELL" }],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(e).toMatchObject({
      kind: "inbound_message",
      type: "contact",
      text: "Maria Silva",
      sharedContact: { name: "Maria Silva", phone_number: "+5511999887766" },
    });
  });

  it("extrai status de entrega, inclusive o erro quando falha", () => {
    const eventos = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba1",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "num-B" },
                statuses: [
                  { id: "wamid.A", status: "delivered", recipient_id: "5531999" },
                  {
                    id: "wamid.B",
                    status: "failed",
                    recipient_id: "5531888",
                    errors: [{ code: 131047, title: "Re-engagement message" }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(eventos).toHaveLength(2);
    expect(eventos[1]).toMatchObject({
      kind: "message_status",
      phoneNumberId: "num-B",
      externalId: "wamid.B",
      status: "failed",
      errorCode: 131047,
    });
  });

  it("campo desconhecido é IGNORADO, não erro — senão a Meta re-entrega em loop", () => {
    const eventos = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [{ id: "w", changes: [{ field: "account_alerts", value: { qualquer: "coisa" } }] }],
    });
    expect(eventos).toEqual([]);
  });

  it("objeto que não é whatsapp_business_account não produz evento", () => {
    expect(parseMetaWebhook({ object: "page", entry: [{ id: "x" }] })).toEqual([]);
  });

  it("template sem name/language é descartado — não vira linha meia-boca", () => {
    const eventos = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "w",
          changes: [{ field: "message_template_status_update", value: { event: "APPROVED" } }],
        },
      ],
    });
    expect(eventos).toEqual([]);
  });

  it('rejected_reason "NONE" vira null — achado na prova AO VIVO com a Meta', () => {
    // O template real `deskcomm_prova_webhook_0088` foi aprovado e a Meta mandou
    // `reason: "NONE"`. O handler gravou o literal enquanto o sync gravava null:
    // a MESMA coluna com duas convenções, dependendo de quem tocou por último.
    // Sem este caso, o defeito volta na próxima vez que alguém mexer no parse.
    const [e] = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "w",
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "APPROVED",
                reason: "NONE",
                message_template_name: "t",
                message_template_language: "pt_BR",
              },
            },
          ],
        },
      ],
    });
    expect(e).toMatchObject({ event: "APPROVED", reason: null });
  });

  it("motivo de recusa DE VERDADE é preservado", () => {
    const [e] = parseMetaWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "w",
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "REJECTED",
                reason: "INVALID_FORMAT",
                message_template_name: "t",
                message_template_language: "pt_BR",
              },
            },
          ],
        },
      ],
    });
    expect(e).toMatchObject({ event: "REJECTED", reason: "INVALID_FORMAT" });
  });

  it("envelope vazio ou sem entry não estoura", () => {
    expect(parseMetaWebhook({})).toEqual([]);
    expect(parseMetaWebhook({ object: "whatsapp_business_account" })).toEqual([]);
  });
});
