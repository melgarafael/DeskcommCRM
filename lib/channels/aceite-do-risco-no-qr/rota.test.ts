import type * as PairingModule from "@/lib/channels/pairing-code";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: vi.fn(),
  mfa: vi.fn(),
  support: vi.fn(),
  createClient: vi.fn(),
  createAdmin: vi.fn(),
  audit: vi.fn(),
  request: vi.fn(),
  fetch: vi.fn(),
  loadOnboarding: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: h.mfa }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.support }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { error: h.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/channels/pairing-code", async (original) => ({
  ...(await original<typeof PairingModule>()),
  requestChannelPairingCode: h.request,
}));
vi.mock("@/lib/channels/onboarding-session", () => ({
  loadOnboardingChannel: h.loadOnboarding,
}));

import { POST as aceitarRisco } from "@/app/api/v1/channel-sessions/[id]/qr-risk-acceptance/route";
import { GET as pedirQr } from "@/app/api/v1/channel-sessions/[id]/qr/route";
import { POST as gerarCodigo } from "@/app/api/v1/channel-sessions/[id]/pairing-code/route";
import { GET as pedirQrDoOnboarding } from "@/app/api/v1/onboarding/whatsapp/qr/route";
import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import { hashDoTextoDoAceite } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const CANAL = "44444444-4444-4444-8444-444444444444";
const NOME_DA_SESSAO = "org_22222222";
const TEXTO = "A Meta pode restringir o número ligado por QR Code. Leio e aceito o risco.";
const OUTRO_TEXTO = "Aviso novo, ainda não mostrado na tela.";
const HASH = hashDoTextoDoAceite(TEXTO);

type Linha = Record<string, unknown>;

let configuracao: Array<{ chave: string; valor: string }>;
let auditorias: Linha[];
let sessaoExiste: boolean;
let leituraDaConfiguracaoFalha: boolean;

function definirConfiguracao(exigir: boolean, texto = TEXTO) {
  configuracao = [
    { chave: CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, valor: exigir ? "ligado" : "desligado" },
    { chave: CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR, valor: texto },
  ];
}

function registrarAceiteNoLog(over: Linha = {}) {
  auditorias.push({
    action: "channel.qr_risk_accepted",
    actor_user_id: USER,
    organization_id: ORG,
    resource_type: "channel_session",
    resource_id: CANAL,
    metadata: { texto_aceito: TEXTO, texto_hash: HASH },
    ...over,
  });
}

function adminDeMentira() {
  return {
    from(tabela: string) {
      const filtros: Array<(linha: Linha) => boolean> = [];
      const contem: Array<{ coluna: string; valor: Linha }> = [];
      const q = {
        select() {
          return q;
        },
        in(coluna: string, valores: unknown[]) {
          filtros.push((linha) => Array.isArray(valores) && valores.includes(linha[coluna]));
          return q;
        },
        eq(coluna: string, valor: unknown) {
          filtros.push((linha) => linha[coluna] === valor);
          return q;
        },
        contains(coluna: string, valor: Linha) {
          contem.push({ coluna, valor });
          return q;
        },
        limit() {
          return q;
        },
        maybeSingle() {
          return Promise.resolve({ data: null, error: null });
        },
        then(resolver: (valor: unknown) => unknown, rejeitar?: (erro: unknown) => unknown) {
          if (tabela === "platform_config" && leituraDaConfiguracaoFalha)
            return Promise.resolve({ data: null, error: { message: "banco indisponível" } }).then(
              resolver,
              rejeitar,
            );
          const fonte =
            tabela === "platform_config"
              ? configuracao
              : tabela === "api_audit_log"
                ? auditorias
                : [];
          const linhas = fonte.filter(
            (linha) =>
              filtros.every((filtro) => filtro(linha)) &&
              contem.every(({ coluna, valor }) =>
                Object.entries(valor).every(
                  (item) =>
                    (linha[coluna] as Record<string, unknown> | undefined)?.[item[0]] ===
                    item[1],
                ),
              ),
          );
          return Promise.resolve({ data: linhas, error: null }).then(resolver, rejeitar);
        },
      };
      return q;
    },
  };
}

const sessaoDaCanal = {
  id: CANAL,
  organization_id: ORG,
  waha_session_name: NOME_DA_SESSAO,
  status: "SCAN_QR_CODE",
  status_reason: null,
  metadata: null,
  archived_at: null,
};

function clienteDoUsuario() {
  return {
    from(tabela: string) {
      const q = {
        select() {
          return q;
        },
        eq() {
          return q;
        },
        maybeSingle() {
          return Promise.resolve({
            data: tabela === "channel_sessions" && sessaoExiste ? sessaoDaCanal : null,
            error: null,
          });
        },
      };
      return q;
    },
  };
}

const chamarAceite = (body: unknown = { texto_hash: HASH }, id = CANAL) =>
  aceitarRisco(
    new Request(`http://localhost/api/v1/channel-sessions/${id}/qr-risk-acceptance`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

const chamarQr = () =>
  pedirQr(new Request(`http://localhost/api/v1/channel-sessions/${CANAL}/qr`), {
    params: Promise.resolve({ id: CANAL }),
  });

const chamarCodigo = () =>
  gerarCodigo(
    new Request(`http://localhost/api/v1/channel-sessions/${CANAL}/pairing-code`, {
      method: "POST",
      body: JSON.stringify({ phone_number: "+55 (11) 99999-1234" }),
    }),
    { params: Promise.resolve({ id: CANAL }) },
  );

const chamarQrDoOnboarding = () =>
  pedirQrDoOnboarding(new Request("http://localhost/api/v1/onboarding/whatsapp/qr"));

beforeEach(() => {
  vi.clearAllMocks();
  configuracao = [];
  auditorias = [];
  sessaoExiste = true;
  leituraDaConfiguracaoFalha = false;
  process.env.WAHA_API_BASE_URL = "https://transporte.invalido";
  process.env.WAHA_API_KEY = "chave-de-teste";
  vi.stubGlobal("fetch", h.fetch);

  h.role.mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { id: USER, idioma: "pt-BR" },
  });
  h.mfa.mockResolvedValue(false);
  h.support.mockResolvedValue(null);
  h.createClient.mockResolvedValue(clienteDoUsuario());
  h.createAdmin.mockImplementation(adminDeMentira);
  h.audit.mockImplementation(async (entrada: Linha) => {
    auditorias.push({
      action: entrada.action,
      actor_user_id: entrada.actorUserId,
      organization_id: entrada.organizationId,
      resource_type: entrada.resourceType,
      resource_id: entrada.resourceId,
      metadata: entrada.metadata ?? {},
    });
  });
  h.request.mockResolvedValue({ code: "ABCD-1234" });
  h.fetch.mockResolvedValue(
    new Response("imagem-falsa", {
      status: 200,
      headers: { "content-type": "image/png" },
    }),
  );
  h.loadOnboarding.mockResolvedValue({
    id: CANAL,
    waha_session_name: NOME_DA_SESSAO,
    status: "SCAN_QR_CODE",
    archived_at: null,
  });
});

describe("aceite do risco do pareamento por QR (#6286)", () => {
  it("grava channel.qr_risk_accepted com ator, organização, sessão, texto e hash antes de liberar", async () => {
    definirConfiguracao(true);
    const resposta = await chamarAceite();

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get("cache-control")).toContain("no-store");
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.qr_risk_accepted",
        actorUserId: USER,
        organizationId: ORG,
        resourceType: "channel_session",
        resourceId: CANAL,
        metadata: expect.objectContaining({
          texto_aceito: TEXTO,
          texto_hash: HASH,
          channel_session_id: CANAL,
        }),
      }),
    );
    expect(await resposta.json()).toMatchObject({
      data: { registrado: true, texto_hash: HASH },
    });
    expect(auditorias.some((linha) => linha.action === "channel.qr_risk_accepted")).toBe(true);
  });

  it("recusa aceite de um texto que não é a versão publicada e não grava auditoria", async () => {
    definirConfiguracao(true, OUTRO_TEXTO);
    const resposta = await chamarAceite({ texto_hash: HASH });

    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({
      error: { code: "qr_risk_text_changed" },
    });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("com a opção desligada, o fluxo é o de hoje: não exige aceite nem chama a trava", async () => {
    const aceite = await chamarAceite();
    expect(aceite.status).toBe(409);
    expect(await aceite.json()).toMatchObject({ error: { code: "qr_risk_not_required" } });

    const qr = await chamarQr();
    expect(qr.status).toBe(200);
    expect(h.fetch).toHaveBeenCalledTimes(1);

    const codigo = await chamarCodigo();
    expect(codigo.status).toBe(200);
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.qr_risk_accepted" }),
    );
  });

  it("não responde ok se o audit() não gravou: sem registro, o aceite falha em vez de mostrar QR quebrado", async () => {
    definirConfiguracao(true);
    h.audit.mockResolvedValue(undefined);
    const resposta = await chamarAceite();

    expect(resposta.status).toBe(500);
    expect(await resposta.json()).toMatchObject({ error: { code: "audit_failed" } });
  });

  it("a rota do QR recusa sem aceite gravado e não chama o transporte", async () => {
    definirConfiguracao(true);
    const resposta = await chamarQr();

    expect(resposta.status).toBe(409);
    expect(resposta.headers.get("x-channel-state")).toBe("qr_risk_acceptance_required");
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("a rota do QR libera quando existe o aceite desta pessoa, sessão e texto", async () => {
    definirConfiguracao(true);
    registrarAceiteNoLog();
    const resposta = await chamarQr();

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get("content-type")).toContain("image/png");
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("a rota do código de pareamento recusa sem aceite gravado e não pede código", async () => {
    definirConfiguracao(true);
    const resposta = await chamarCodigo();

    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({
      error: { code: "qr_risk_acceptance_required" },
    });
    expect(h.request).not.toHaveBeenCalled();
  });

  it("a rota do código de pareamento libera com o aceite gravado", async () => {
    definirConfiguracao(true);
    registrarAceiteNoLog();
    const resposta = await chamarCodigo();

    expect(resposta.status).toBe(200);
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.pairing_code_requested", resourceId: CANAL }),
    );
  });

  it("a rota de QR do onboarding recusa sem aceite gravado e não chama o transporte", async () => {
    definirConfiguracao(true);
    const resposta = await chamarQrDoOnboarding();

    expect(resposta.status).toBe(409);
    expect(resposta.headers.get("x-channel-state")).toBe("qr_risk_acceptance_required");
    expect(await resposta.json()).toMatchObject({ error: { code: "qr_risk_acceptance_required" } });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("a rota de QR do onboarding libera com o aceite gravado da sessão do onboarding", async () => {
    definirConfiguracao(true);
    registrarAceiteNoLog();
    const resposta = await chamarQrDoOnboarding();

    expect(resposta.status).toBe(200);
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("configuração que não pôde ser lida fecha: as portas respondem 503 e nada é entregue", async () => {
    leituraDaConfiguracaoFalha = true;

    const qr = await chamarQr();
    expect(qr.status).toBe(503);
    expect(await qr.json()).toMatchObject({ error: { code: "unavailable" } });

    const codigo = await chamarCodigo();
    expect(codigo.status).toBe(503);
    expect(await codigo.json()).toMatchObject({ error: { code: "unavailable" } });

    const onboarding = await chamarQrDoOnboarding();
    expect(onboarding.status).toBe(503);
    expect(await onboarding.json()).toMatchObject({ error: { code: "unavailable" } });

    // A rota do aceite não afirma "não exige" sobre uma configuração que não leu.
    const aceite = await chamarAceite();
    expect(aceite.status).toBe(503);
    expect(await aceite.json()).toMatchObject({ error: { code: "unavailable" } });

    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.logError).toHaveBeenCalledWith(
      expect.stringContaining("platform_config"),
      expect.objectContaining({ erro: "banco indisponível" }),
    );
  });

  it("a imagem do QR sai com o tipo canônico; o que não é imagem conhecida sai como anexo", async () => {
    for (const [doCanal, tipo, anexo] of [
      ["IMAGE/PNG", "image/png", null],
      ["image/png,image/jpeg", "application/octet-stream", "attachment"],
    ] as const) {
      h.fetch.mockImplementation(
        async () => ({ ok: true, status: 200, headers: { get: () => doCanal }, arrayBuffer: async () => new ArrayBuffer(1) }),
      );
      for (const resposta of [await chamarQr(), await chamarQrDoOnboarding()]) {
        expect(resposta.status).toBe(200);
        expect(resposta.headers.get("content-type")).toBe(tipo);
        expect(resposta.headers.get("content-disposition")).toBe(anexo);
      }
    }
  });

  it("controle: configuração lida, com a exigência ausente, segue o fluxo de hoje nas três portas", async () => {
    // Um Response por chamada: o corpo só pode ser lido uma vez, e aqui o QR sai duas.
    h.fetch.mockImplementation(
      async () => new Response("imagem-falsa", { status: 200, headers: { "content-type": "image/png" } }),
    );
    const qr = await chamarQr();
    expect(qr.status).toBe(200);
    const codigo = await chamarCodigo();
    expect(codigo.status).toBe(200);
    const onboarding = await chamarQrDoOnboarding();
    expect(onboarding.status).toBe(200);

    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.logError).not.toHaveBeenCalled();
  });
});
