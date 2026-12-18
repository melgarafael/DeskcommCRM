import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { limitarCampos } from "@/lib/webhooks/captacao";
import { ttlDaAutorizacaoMs } from "./gate";
import {
  autorizarCaptacaoParaIA,
  camposDaCaptacao,
  camposDeAutorizacaoDoFormulario,
  reconsentirPorFormulario,
} from "./formulario";
const input = {
  organizationId: "org",
  sourceId: "source",
  leadId: "lead",
  contactId: "contact",
  requestId: "request",
};
describe("form authorization adapter", () => {
  it.each([
    {},
    { consentimento: true },
    { ai_service_consent: "true" },
    { privacy_accepted_at: "now" },
  ])("does not infer explicit AI consent from %j", (payload) => {
    expect(camposDeAutorizacaoDoFormulario(payload).ai_service_consent).toBeNull();
  });
  it("keeps strict completion and explicit consent evidence", () => {
    expect(
      camposDeAutorizacaoDoFormulario({
        ai_service_consent: true,
        submission_status: "partial",
        ai_service_consent_version: "v1",
      }),
    ).toEqual({
      ai_service_consent: true,
      submission_status: "incomplete",
      ai_service_consent_version: "v1",
    });
  });
  // O histórico guarda só os 60 primeiros campos. Recusa cortada = revogação
  // que não acontece; consentimento cortado = autorização que não acontece.
  it.each([true, false])("keeps ai_service_consent=%s through the 60-field cap", (consent) => {
    const proprios = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`campo_${i}`, "x"]));
    const guardado = limitarCampos(
      camposDaCaptacao(
        proprios,
        { ai_service_consent: consent, submission_status: "completed", ai_service_consent_version: "v1" },
        true,
      ),
    );
    expect(guardado.ai_service_consent).toBe(consent);
    expect(guardado.submission_status).toBe("completed");
    expect(guardado.ai_service_consent_version).toBe("v1");
  });
  // A hora do aceite ASSINADA no corpo é o que ordena o reconsentimento contra a recusa (doc 539).
  it("keeps the signed acceptance time when it is text", () => {
    expect(
      camposDeAutorizacaoDoFormulario({ ai_service_consent: true, ai_service_consent_at: "2026-12-18T12:00:00-03:00" }),
    ).toMatchObject({ ai_service_consent_at: "2026-12-18T12:00:00-03:00" });
  });
  it.each([1734530400, "x".repeat(41), null])("drops an acceptance time that is not short text: %j", (valor) => {
    expect(camposDeAutorizacaoDoFormulario({ ai_service_consent_at: valor })).not.toHaveProperty("ai_service_consent_at");
  });
  it("adds no authorization evidence when the source option is off", () => {
    expect(camposDaCaptacao({ a: 1 }, { ai_service_consent: true }, false)).toEqual({ a: 1 });
  });
  it("passes server resolved identities to atomic authorization", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    expect(await autorizarCaptacaoParaIA({ rpc } as unknown as SupabaseClient, input)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("fn_authorize_ai_form_capture", {
      p_organization_id: "org",
      p_source_id: "source",
      p_lead_id: "lead",
      p_contact_id: "contact",
      p_request_id: "request",
      p_ttl_ms: Math.round(ttlDaAutorizacaoMs(process.env)),
    });
  });
  // A renovação no banco usa a régua do gate, não um default próprio.
  it("sends the gate TTL knob to the database", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    vi.stubEnv("AI_ALLOWLIST_TTL_DAYS", "3");
    try {
      await autorizarCaptacaoParaIA({ rpc } as unknown as SupabaseClient, input);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(rpc).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ p_ttl_ms: 3 * 24 * 60 * 60 * 1000 }));
  });
  // O parâmetro é `bigint`: 1.1 dia em ms (95040000.00000001) não entra e a recusa não revogaria.
  it("sends a whole-millisecond TTL when the knob has fractional days", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    vi.stubEnv("AI_ALLOWLIST_TTL_DAYS", "1.1");
    try {
      await autorizarCaptacaoParaIA({ rpc } as unknown as SupabaseClient, input);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(rpc).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ p_ttl_ms: 95040000 }));
  });
  it("keeps the lead available for human care on database failure", async () => {
    const rpc = vi.fn().mockRejectedValue(new Error("database unavailable"));
    expect(await autorizarCaptacaoParaIA({ rpc } as unknown as SupabaseClient, input)).toBe(false);
  });
});

// Doc 539, opção A: só o titular desfaz a recusa, por um envio novo do formulário. Quem decide é o banco
// (`fn_reconsentir_atendimento_automatizado`); aqui, que a identidade vem do servidor e que falha não retira.
describe("o titular desfaz a própria recusa pelo formulário", () => {
  const envio = { ...input, casouPeloTelefone: true };
  it("manda ao banco as identidades resolvidas no servidor", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    expect(await reconsentirPorFormulario({ rpc } as unknown as SupabaseClient, envio)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("fn_reconsentir_atendimento_automatizado", {
      p_organization_id: "org",
      p_source_id: "source",
      p_lead_id: "lead",
      p_contact_id: "contact",
      p_request_id: "request",
      p_casou_pelo_telefone: true,
    });
  });
  it("contato casado pelo e-mail: nem chama o banco, a recusa fica", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    expect(await reconsentirPorFormulario({ rpc } as unknown as SupabaseClient, { ...input, casouPeloTelefone: false })).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["o banco não retirou", { data: false, error: null }],
    ["o banco recusou", { data: null, error: { message: "permission denied" } }],
  ])("%s: a recusa fica", async (_nome, resposta) => {
    const rpc = vi.fn().mockResolvedValue(resposta);
    expect(await reconsentirPorFormulario({ rpc } as unknown as SupabaseClient, envio)).toBe(false);
  });
  it("banco fora do ar: a recusa fica", async () => {
    const rpc = vi.fn().mockRejectedValue(new Error("database unavailable"));
    expect(await reconsentirPorFormulario({ rpc } as unknown as SupabaseClient, envio)).toBe(false);
  });
});
