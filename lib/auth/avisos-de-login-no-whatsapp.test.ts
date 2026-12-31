import { describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { avisoDeLoginNoWhatsAppLigado } from "@/lib/schemas/settings";

import { aplicaAvisoDeLogin, type AvisoDeLoginDeps } from "./avisos-de-login-no-whatsapp";

const AGORA = new Date("2026-12-31T12:00:00.000Z");
const trancada: EventRow = {
  id: "e1",
  organization_id: "org-1",
  event_type: "auth.login_trancado",
  entity_kind: "user",
  entity_id: "ana",
  payload: {},
  metadata: {},
  consumed_by: [],
  attempts: 0,
  created_at: "2026-12-31T11:59:00.000Z",
};
const pico: EventRow = {
  ...trancada,
  event_type: "auth.pico_de_falhas_de_login",
  entity_kind: "organization",
  entity_id: "org-1",
  payload: { falhas: 23, contas: 5 },
};

function montar(over: { ligado?: boolean; config?: unknown; nome?: string | null; canal?: object; origem?: "worker" | "request" } = {}) {
  const envia = vi.fn(async (..._a: unknown[]) => ({ externalId: "x" }));
  const audita = vi.fn();
  const deps: AvisoDeLoginDeps = {
    db: {
      preferencia: async () => over.ligado ?? true,
      nomeDaPessoaTrancada: async () => (over.nome === undefined ? "Ana" : over.nome),
      carregaConfig: async () =>
        (over.config === undefined
          ? { organization_id: "org-1", channel_session_id: "c1", telefone_destino: "+5511999990000", ligado: true }
          : over.config) as never,
      carregaCanal: async () =>
        ({ id: "c1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true, ...over.canal }) as never,
      destinoEhDaPropriaOrganizacao: async () => false,
      registraJidDoAviso: async () => undefined,
      marcaDaOrganizacao: async () => ({ nome: "Acme", idioma: "pt-BR" as const }),
    },
    transporte: { configurado: async () => true, resolveDestino: async () => "5511999990000@c.us", envia: envia as never },
    pacing: { decide: async () => ({ liberado: true }), registraEnvio: async () => undefined },
    clock: () => AGORA,
    urlPublica: "https://crm.exemplo.com.br",
    origemDoDreno: () => over.origem ?? "worker",
    audita,
  };
  return { deps, envia, audita };
}

describe("aviso de login no WhatsApp", () => {
  it("nasce desligado e só o `true` liga", () => {
    expect(avisoDeLoginNoWhatsAppLigado(null)).toBe(false);
    expect(avisoDeLoginNoWhatsAppLigado({ security: { mfa_required: true } })).toBe(false);
    expect(avisoDeLoginNoWhatsAppLigado({ security: { avisar_login_no_whatsapp: true } })).toBe(true);
  });

  it("conta trancada: nome, link da Equipe e destino mascarado na auditoria", async () => {
    const { deps, envia, audita } = montar();
    expect(await aplicaAvisoDeLogin(deps, trancada)).toMatchObject({ status: "ok" });
    const corpo = envia.mock.calls[0]![3] as string;
    expect(corpo).toContain("Acme: o login de Ana foi trancado");
    expect(corpo).toContain("https://crm.exemplo.com.br/app/team");
    expect(audita).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.aviso_whatsapp_enviado", metadata: expect.objectContaining({ destino_mascarado: "••••0000" }) }),
    );
  });

  it("pico: números e link de Segurança", async () => {
    const { deps, envia } = montar();
    await aplicaAvisoDeLogin(deps, pico);
    const corpo = envia.mock.calls[0]![3] as string;
    expect(corpo).toContain("23 senhas erradas em 10 minutos, em 5 contas");
    expect(corpo).toContain("/app/settings/security");
  });

  it.each([
    ["desligado", { ligado: false }, "skipped"],
    ["sem_configuracao", { config: null }, "skipped"],
    ["conta_ja_destrancada", { nome: null }, "skipped"],
    ["canal_nao_aceita_aviso_livre", { canal: { aceitaMensagemLivre: false } }, "skipped"],
    ["canal FAILED", { canal: { status: "FAILED" } }, "retry"],
    ["adiado: dreno dentro da requisição", { origem: "request" as const }, "retry"],
  ])("%s: não envia", async (detail, over, status) => {
    const { deps, envia } = montar(over);
    expect(await aplicaAvisoDeLogin(deps, trancada)).toMatchObject({ status, detail });
    expect(envia).not.toHaveBeenCalled();
  });

  it("evento de mais de 30 minutos não vira mensagem", async () => {
    const { deps, envia } = montar();
    const velho = { ...trancada, created_at: "2026-12-31T11:00:00.000Z" };
    expect(await aplicaAvisoDeLogin(deps, velho)).toMatchObject({ status: "skipped", detail: "evento_velho" });
    expect(envia).not.toHaveBeenCalled();
  });
});
