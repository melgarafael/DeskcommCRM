import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * MMS (#4415, fatia 2): a foto que chega por SMS. O que se prova aqui é a
 * fronteira com o fornecedor: o webhook só entrega ids, o download remonta o
 * endereço sobre a conta DA CONEXÃO, e a chave nunca segue o redirecionamento.
 */
const CONFERIDO = [{ address: "93.184.216.34", family: 4 }];
const destinoResolvido = vi.fn(async (_host: string) => CONFERIDO);
const segundoPedido = vi.fn();
vi.mock("@/lib/automation/outbound-ip", () => ({
  assertDestinoResolvidoSeguro: (host: string) => destinoResolvido(host),
}));

vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (...args: unknown[]) => segundoPedido(...args),
}));

import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";
import {
  baixarMidiaDoSms,
  lerReferenciaDaMidia,
  lerSmsRecebido,
  referenciaDaMidia,
  tipoDaMidia,
} from "@/lib/channels/sms/twilio";

// Montado em pedaços: o literal inteiro tem a forma de id real e o scanner de
// segredos do GitHub recusa o push. É falso.
const CONTA = "AC" + "0123456789abcdef".repeat(2);
const OUTRA_CONTA = "AC" + "f".repeat(32);
const MM = "MM" + "a".repeat(32);
const ME1 = "ME" + "1".repeat(32);
const ME2 = "ME" + "2".repeat(32);
const CREDS = { accountSid: CONTA, authToken: "test_auth_token_123" };
const urlDaMidia = (conta: string, msg: string, me: string) =>
  `https://api.twilio.com/2010-04-01/Accounts/${conta}/Messages/${msg}/Media/${me}`;

const BASE = { MessageSid: MM, AccountSid: CONTA, From: "+14155550100", To: "+14155550199", Body: "Ceiling" };

describe("leitura do MMS no webhook", () => {
  it("guarda só os ids e o tipo de cada mídia da conta e da mensagem do SMS", () => {
    const r = lerSmsRecebido({
      ...BASE,
      NumMedia: "2",
      MediaUrl0: urlDaMidia(CONTA, MM, ME1),
      MediaContentType0: "image/jpeg",
      MediaUrl1: urlDaMidia(CONTA, MM, ME2),
      MediaContentType1: "image/png; charset=binary",
    });
    expect(r.ok && r.sms.midias).toEqual([
      { mensagemId: MM, midiaId: ME1, mime: "image/jpeg" },
      { mensagemId: MM, midiaId: ME2, mime: "image/png" },
    ]);
    expect(r.ok && r.sms.quantidadeDeMidias).toBe(2);
  });

  it("URL de outro host, de outra conta ou de outra mensagem fica de fora, e a contagem diz quantas", () => {
    const r = lerSmsRecebido({
      ...BASE,
      NumMedia: "3",
      MediaUrl0: `https://169.254.169.254/2010-04-01/Accounts/${CONTA}/Messages/${MM}/Media/${ME1}`,
      MediaUrl1: urlDaMidia(OUTRA_CONTA, MM, ME1),
      MediaUrl2: urlDaMidia(CONTA, "MM" + "b".repeat(32), ME2),
    });
    expect(r.ok && r.sms.midias).toEqual([]);
    expect(r.ok && r.sms.quantidadeDeMidias).toBe(3);
  });

  it("SMS sem mídia continua com a lista vazia", () => {
    const r = lerSmsRecebido({ ...BASE, NumMedia: "0" });
    expect(r.ok && r.sms.midias).toEqual([]);
  });
});

describe("referência da mídia", () => {
  it("vai e volta, e recusa o que não é referência de mídia de SMS", () => {
    const ref = referenciaDaMidia({ mensagemId: MM, midiaId: ME1 });
    expect(ref).toBe(`sms-media:${MM}/${ME1}`);
    expect(lerReferenciaDaMidia(ref)).toEqual({ mensagemId: MM, midiaId: ME1 });
    expect(lerReferenciaDaMidia(urlDaMidia(CONTA, MM, ME1))).toBeNull();
    expect(lerReferenciaDaMidia(`sms-media:${MM}/${ME1}/../x`)).toBeNull();
    expect(lerReferenciaDaMidia(`sms-media:${MM}/nao-e-id`)).toBeNull();
  });

  it("o tipo da linha sai do mime", () => {
    expect(tipoDaMidia("image/jpeg")).toBe("image");
    expect(tipoDaMidia("video/3gpp")).toBe("video");
    expect(tipoDaMidia("audio/amr")).toBe("audio");
    expect(tipoDaMidia("text/vcard")).toBe("document");
    expect(tipoDaMidia(null)).toBe("document");
  });
});

describe("download da mídia", () => {
  beforeEach(() => {
    destinoResolvido.mockClear();
    segundoPedido.mockReset();
  });
  const REF = referenciaDaMidia({ mensagemId: MM, midiaId: ME1 });
  const CDN = "https://media.cdn.exemplo.com/arquivo/abc.jpg";

  it("vai à API na conta da conexão com a chave, e segue o redirecionamento SEM a chave", async () => {
    const f = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(null, { status: 307, headers: { location: CDN } }),
    );
    segundoPedido.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    const r = await baixarMidiaDoSms(CREDS, REF, "image/png", f as unknown as typeof fetch);
    expect(r.mime).toBe("image/jpeg");
    expect([...r.buffer]).toEqual([1, 2, 3]);

    expect(f).toHaveBeenCalledTimes(1);
    const [primeira] = f.mock.calls;
    const [segunda] = segundoPedido.mock.calls;
    expect(String(primeira?.[0])).toBe(urlDaMidia(CONTA, MM, ME1));
    expect((primeira?.[1]?.headers as Record<string, string>).Authorization).toBe(
      "Basic " + Buffer.from(`${CONTA}:test_auth_token_123`).toString("base64"),
    );
    expect(primeira?.[1]?.redirect).toBe("manual");
    expect(String(segunda?.[0])).toBe(CDN);
    expect(JSON.stringify(segunda?.[1] ?? {})).not.toContain("Authorization");
    expect(destinoResolvido).toHaveBeenCalledWith("media.cdn.exemplo.com");
    expect(segunda?.[2]).toEqual(CONFERIDO);
  });

  it("redirecionamento para endereço privado é recusado antes do segundo pedido", async () => {
    const f = vi.fn(async () => new Response(null, { status: 307, headers: { location: "http://10.0.0.5/x" } }));
    await expect(baixarMidiaDoSms(CREDS, REF, null, f as unknown as typeof fetch)).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
    expect(segundoPedido).not.toHaveBeenCalled();
  });

  it("referência que não é de mídia de SMS nem sai da máquina", async () => {
    const f = vi.fn();
    await expect(baixarMidiaDoSms(CREDS, "https://169.254.169.254/latest", null, f as unknown as typeof fetch)).rejects.toThrow(
      "sms_media_referencia_invalida",
    );
    expect(f).not.toHaveBeenCalled();
  });

  it("arquivo acima do teto do bucket é recusado", async () => {
    const f = vi.fn(async () =>
      new Response("x", { status: 200, headers: { "content-type": "video/mp4", "content-length": String(MAX_MEDIA_BYTES + 1) } }),
    );
    await expect(baixarMidiaDoSms(CREDS, REF, null, f as unknown as typeof fetch)).rejects.toBeInstanceOf(MediaTooLargeError);
  });

  it("falha do fornecedor sai com o status, sem a chave no texto", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 404 }));
    const erro = await baixarMidiaDoSms(CREDS, REF, null, f as unknown as typeof fetch).catch((e: Error) => e);
    expect(String(erro)).toContain("sms_media_404");
    expect(String(erro)).not.toContain(CREDS.authToken);
  });
});
