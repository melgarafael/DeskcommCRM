import { describe, expect, it } from "vitest";

import {
  lerEntregaFzap,
  redigirEntregaFzap,
  verifyFzapInbound,
} from "@/lib/channels/fzap/webhook";

const SEGREDO = "s".repeat(32);
const TOKEN_INST = "t".repeat(24);

function headers(extra: Record<string, string> = {}) {
  return new Headers(extra);
}

describe("parser FZAP — dois envelopes documentados e recusa visível", () => {
  it("aceita JSON {type, event, extras, token} e classifica Message", () => {
    const raw = JSON.stringify({
      type: "Message",
      token: TOKEN_INST,
      event: { Info: { ID: "ABC", Chat: "5511999@s.whatsapp.net", IsFromMe: false }, Message: { conversation: "oi" } },
      base64: "dGVzdGU=",
      mimeType: "image/png",
    });
    const r = lerEntregaFzap(raw, new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Message");
      expect(r.envelope.token).toBe(TOKEN_INST);
      expect(r.envelope.extras.base64).toBe("dGVzdGU=");
      expect(r.envelope.evento.Info).toBeTruthy();
    }
  });

  it("aceita form-urlencoded com jsonData/type/token/instanceName/file", () => {
    const form = new URLSearchParams({
      type: "Receipt",
      token: TOKEN_INST,
      instanceName: "inst",
      jsonData: JSON.stringify({ ID: "MSG1", Chat: "5511@s.whatsapp.net", ReceiptType: "delivered" }),
    });
    const r = lerEntregaFzap(form.toString(), headers({ "content-type": "application/x-www-form-urlencoded" }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Receipt");
      expect(r.envelope.evento.ID).toBe("MSG1");
      expect(r.envelope.instanceName).toBe("inst");
    }
  });

  it("aceita o segundo envelope documentado {event, timestamp, instanceId, data}", () => {
    const raw = JSON.stringify({
      event: "Message",
      timestamp: "2026-12-23T12:00:00Z",
      instanceId: "inst-1",
      data: { message: { id: "ABC" } },
    });
    const r = lerEntregaFzap(raw, new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Message");
      expect(r.envelope.evento.id).toBe("ABC");
    }
  });

  it("evento fora da lista vira 'desconhecido' (observável, sem quebrar) e envelope sem forma é contrato violado", () => {
    const r = lerEntregaFzap(JSON.stringify({ type: "Presence", event: {} }), new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.envelope.tipo).toBe("desconhecido");
    const ruim = lerEntregaFzap(JSON.stringify({ nada: true }), new Headers());
    expect(ruim.ok).toBe(false);
    if (!ruim.ok) {
      expect(ruim.motivo).toBe("contrato");
      expect(ruim.campos.length).toBeGreaterThan(0);
    }
    const invalido = lerEntregaFzap("isto não é json", new Headers());
    expect(invalido.ok).toBe(false);
    if (!invalido.ok) expect(invalido.motivo).toBe("json_invalido");
  });
});

describe("autenticação FZAP — tempo constante e fallback condicionado", () => {
  const raw = JSON.stringify({ type: "Message", token: TOKEN_INST, event: {} });

  it("aceita x-fzap-secret igual e recusa diferente/ausente/segredo vazio", () => {
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": SEGREDO }), secret: SEGREDO })).toBe(true);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "x".repeat(32) }), secret: SEGREDO })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers(), secret: SEGREDO })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "" }), secret: null })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "curto" }), secret: "curto" })).toBe(false);
  });

  it("fallback pelo token do corpo fica DESLIGADO por padrão e só aceita quando ligado + igual ao token da instância", () => {
    expect(
      verifyFzapInbound({ rawBody: raw, headers: headers(), secret: SEGREDO, instanceToken: TOKEN_INST }),
    ).toBe(false);
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers(),
        secret: SEGREDO,
        instanceToken: TOKEN_INST,
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(true);
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers(),
        secret: SEGREDO,
        instanceToken: "outro-token-de-teste",
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(false);
    // Com header presente mas errado, o fallback NÃO salva.
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers({ "x-fzap-secret": "x".repeat(32) }),
        secret: SEGREDO,
        instanceToken: TOKEN_INST,
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(false);
  });
});

describe("redação antes de arquivar", () => {
  it("remove token/segredo do JSON e do form e tira x-fzap-secret dos headers", () => {
    const rawJson = JSON.stringify({ type: "Message", token: TOKEN_INST, event: { segredo: "ok" } });
    const r1 = redigirEntregaFzap(rawJson, headers({ "x-fzap-secret": SEGREDO, "content-type": "application/json" }));
    expect(r1.rawBody).not.toContain(TOKEN_INST);
    expect(r1.headers["x-fzap-secret"]).toBeUndefined();
    expect(JSON.parse(r1.rawBody).token).toBe("[redigido]");
    expect(JSON.parse(r1.rawBody).event.segredo).toBe("ok");

    const form = new URLSearchParams({ type: "Message", token: TOKEN_INST, jsonData: "{}" }).toString();
    const r2 = redigirEntregaFzap(form, headers({ "content-type": "application/x-www-form-urlencoded" }));
    expect(r2.rawBody).not.toContain(TOKEN_INST);
    expect(new URLSearchParams(r2.rawBody).get("token")).toBe("[redigido]");
    expect(new URLSearchParams(r2.rawBody).get("type")).toBe("Message");
  });

  it("JSON malformado ainda redige token/secret/authorization/Bearer por regex", () => {
    const malformado =
      '{"type":"Message","token":"segredo-x","secret":"segredo-y","authorization":"Bearer abc123","x-fzap-secret":"segredo-z"}';
    const r = redigirEntregaFzap(malformado.slice(0, -1), headers({ "content-type": "application/json" }));
    expect(r.rawBody).not.toContain("segredo-x");
    expect(r.rawBody).not.toContain("segredo-y");
    expect(r.rawBody).not.toContain("segredo-z");
    expect(r.rawBody).not.toContain("abc123");
    expect(r.rawBody).toContain('"token":"[redigido]"');
    expect(r.rawBody).toContain("[redigido]");
  });

  it("jsonData inválido no form é redigido por regex e o token do form continua mascarado", () => {
    const form = new URLSearchParams({
      type: "Message",
      token: TOKEN_INST,
      jsonData: '{"token":"segredo-json","from":"5511"',
    }).toString();
    const r = redigirEntregaFzap(
      form,
      headers({ "content-type": "application/x-www-form-urlencoded" }),
    );
    expect(r.rawBody).not.toContain(TOKEN_INST);
    expect(r.rawBody).not.toContain("segredo-json");
    const saida = new URLSearchParams(r.rawBody);
    expect(saida.get("token")).toBe("[redigido]");
    expect(saida.get("jsonData")).toContain('"token":"[redigido]"');
    expect(saida.get("jsonData")).toContain("5511");
  });
});
