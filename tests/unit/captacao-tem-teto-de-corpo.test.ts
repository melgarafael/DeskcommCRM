/**
 * O envio da captação tem tamanho máximo, contado enquanto chega: o que passa
 * responde 413, aparece em "Leads recebidos" com o motivo e não vira negócio.
 * O envio comprido dentro do teto entra, e a assinatura é conferida sobre os
 * mesmos bytes que chegaram.
 */
import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  registrar: vi.fn(async () => undefined),
  criarLead: vi.fn(),
  fonte: { secret_encrypted: null as string | null },
}));

const FONTE = {
  id: "fonte-1",
  name: "Formulário do site",
  organization_id: "org-1",
  default_pipeline_id: "pipe-1",
  default_stage_id: "stage-1",
  field_map: {},
  form_fields: [],
  redirect_to: null,
  is_active: true,
  authorize_ai_on_capture: false,
};

/** Cadeia do PostgREST que aceita qualquer método e resolve vazio — só a fonte é lida de verdade. */
function cadeia(tabela: string): unknown {
  const resultado = { data: tabela === "webhook_sources" ? { ...FONTE, ...h.fonte } : null, error: null };
  const proxy: unknown = new Proxy(() => undefined, {
    get(_alvo, prop) {
      if (prop === "then") return (ok: (v: unknown) => unknown) => ok(resultado);
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: (t: string) => cadeia(t), rpc: async () => ({ data: null, error: null }) }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/webhooks/captacao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  registrarCaptacao: h.registrar,
}));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "segredo" }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ createLeadHandler: h.criarLead }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({ kickLocalPipeline: async () => undefined }));

import { POST } from "@/app/api/v1/webhooks/in/[token]/route";

const TOKEN = "token-da-fonte-0001";
const MB = 1_048_576;

const enviar = (body: BodyInit, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...headers },
      duplex: "half",
    }),
    { params: Promise.resolve({ token: TOKEN }) },
  ).catch((e: Error) => e);

const envio = (tamanhoDaMensagem: number) =>
  JSON.stringify({ nome: "Dora Conceição", telefone: "+5511999990000", mensagem: "ã".repeat(tamanhoDaMensagem) });

beforeEach(() => {
  h.fonte.secret_encrypted = null;
  h.registrar.mockClear();
  h.criarLead.mockReset().mockRejectedValue(new Error("chegou à criação do negócio"));
});

describe("tamanho do envio na captação", () => {
  it("acima do teto, em partes e sem tamanho declarado: 413, sem ler o resto, com o motivo na tela", async () => {
    const parte = new Uint8Array(64 * 1024).fill(97);
    let partes = 0;
    const corpo = new ReadableStream<Uint8Array>({
      pull(controle) {
        partes += 1;
        if (partes > 160) controle.close();
        else controle.enqueue(parte);
      },
    });

    const res = await enviar(corpo);

    expect((res as Response).status).toBe(413);
    expect(partes, "leu o envio inteiro antes de recusar").toBeLessThan(40);
    expect(h.criarLead).not.toHaveBeenCalled();
    expect(h.registrar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ outcome: "recusado", rejectReason: "envio_grande_demais" }),
    );
  });

  it("comprido e dentro do teto: chega à criação do negócio", async () => {
    const corpo = envio(450_000);
    expect(Buffer.byteLength(corpo)).toBeGreaterThan(0.8 * MB);

    await enviar(corpo);

    expect(h.criarLead).toHaveBeenCalled();
  });

  it("a assinatura confere sobre o texto recebido, com acento e em qualquer tamanho", async () => {
    h.fonte.secret_encrypted = "cifrado";
    const corpo = envio(200_000);
    const assinatura = createHmac("sha256", "segredo").update(corpo).digest("hex");

    await enviar(corpo, { "x-deskcomm-signature": assinatura });
    expect(h.criarLead).toHaveBeenCalledTimes(1);

    const res = await enviar(`${corpo} `, { "x-deskcomm-signature": assinatura });
    expect((res as Response).status).toBe(401);
    expect(h.criarLead).toHaveBeenCalledTimes(1);
  });
});
