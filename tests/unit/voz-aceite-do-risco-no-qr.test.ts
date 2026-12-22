/**
 * #6386 — O PAREAMENTO DE VOZ ENTRA NA EXIGÊNCIA DO ACEITE DO RISCO NO QR.
 *
 * O pareamento de voz também vincula um segundo aparelho ao mesmo número e
 * corre o mesmo risco de sinalização. A decisão foi entrar na mesma exigência
 * das rotas de canal (#6286), com a mesma régua: ator + organização + versão
 * atual do texto (hash). A trava mora no servidor, antes de qualquer chamada ao
 * WaCalls; a tela espelha a decisão e só libera o botão depois do aceite.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  listSessions: vi.fn(),
  canal: null as {
    id: string;
    wacalls_session_id: string | null;
    wacalls_paired_at?: string | null;
  } | null,
  inseridas: [] as Record<string, unknown>[],
  atualizadas: [] as Record<string, unknown>[],
  audit: vi.fn(),
  role: vi.fn(),
  mfa: vi.fn(),
  support: vi.fn(),
  logError: vi.fn(),
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "33333333-3333-4333-8333-333333333333";
const OUTRO_USUARIO = "44444444-4444-4444-8444-444444444444";
const TEXTO = "Aviso de risco da instalação para pareamento por QR Code. Leio e aceito.";
const OUTRO_TEXTO = "Aviso de risco novo, ainda não exibido na tela.";
const HASH = hashDoTextoDoAceite(TEXTO);
const OUTRO_HASH = hashDoTextoDoAceite(OUTRO_TEXTO);

import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import { hashDoTextoDoAceite } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: mocks.mfa }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/env", () => ({
  env: {
    WACALLS_API_BASE_URL: "http://voz.invalid",
    WACALLS_API_TOKEN: "credencial-sintetica",
  },
}));
vi.mock("@/lib/voice/guarda", () => ({ exigirVozLigada: async () => null }));
vi.mock("@/lib/wacalls/client", () => ({
  getWacallsClient: () => ({
    createSession: mocks.createSession,
    deleteSession: mocks.deleteSession,
    listSessions: mocks.listSessions,
  }),
  wacallsFriendlyError: () => "Falha no serviço de voz.",
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        is: () => query,
        maybeSingle: async () => ({ data: mocks.canal, error: null }),
        insert: (linha: Record<string, unknown>) => {
          mocks.inseridas.push(linha);
          mocks.canal = { id: "canal", wacalls_session_id: String(linha.wacalls_session_id) };
          return query;
        },
        update: (patch: Record<string, unknown>) => {
          mocks.atualizadas.push(patch);
          return query;
        },
        single: async () => ({ data: mocks.canal, error: null }),
        then: (ok: (r: unknown) => unknown) => ok({ data: null, error: null }),
      };
      return query;
    },
  }),
}));

type Linha = Record<string, unknown>;
let configuracao: Array<{ chave: string; valor: string }>;
let auditorias: Linha[];
let leituraDaConfiguracaoFalha: boolean;

function definirConfiguracao(exigir: boolean, texto = TEXTO) {
  configuracao = [
    { chave: CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, valor: exigir ? "ligado" : "desligado" },
    { chave: CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR, valor: texto },
  ];
}

function registrarAceiteNoLog(over: Linha = {}) {
  auditorias.push({
    action: "voice.qr_risk_accepted",
    actor_user_id: USER,
    organization_id: ORG,
    resource_type: "organization",
    resource_id: ORG,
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

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: adminDeMentira }));

import { POST as aceitarRisco } from "@/app/api/v1/voice/sessions/qr-risk-acceptance/route";
import { POST as parearVoz } from "@/app/api/v1/voice/sessions/pair/route";

const pedidoDePareamento = () =>
  new Request("http://crm.invalid/api/v1/voice/sessions/pair", {
    method: "POST",
    body: JSON.stringify({}),
    headers: { "Content-Type": "application/json" },
  });

const pedidoDeAceite = (body: unknown = { texto_hash: HASH }) =>
  new Request("http://crm.invalid/api/v1/voice/sessions/qr-risk-acceptance", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  configuracao = [];
  auditorias = [];
  leituraDaConfiguracaoFalha = false;
  mocks.canal = null;
  mocks.inseridas = [];
  mocks.atualizadas = [];
  mocks.createSession.mockResolvedValue({ id: "sessao-voz" });
  mocks.deleteSession.mockResolvedValue(undefined);
  mocks.listSessions.mockResolvedValue([]);
  mocks.role.mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { id: USER, idioma: "pt-BR" },
  });
  mocks.mfa.mockResolvedValue(false);
  mocks.support.mockResolvedValue(null);
  mocks.audit.mockImplementation(async (entrada: Linha) => {
    auditorias.push({
      action: entrada.action,
      actor_user_id: entrada.actorUserId,
      organization_id: entrada.organizationId,
      resource_type: entrada.resourceType,
      resource_id: entrada.resourceId,
      metadata: entrada.metadata ?? {},
    });
  });
});

describe("pareamento de voz exige o aceite do risco no QR (#6386)", () => {
  it("exigir ligado e sem aceite: 409 qr_risk_acceptance_required, WaCalls não é chamado e nada é criado", async () => {
    definirConfiguracao(true);

    const resposta = await parearVoz(pedidoDePareamento());

    expect(resposta.status).toBe(409);
    expect(resposta.headers.get("x-channel-state")).toBe("qr_risk_acceptance_required");
    expect(await resposta.json()).toMatchObject({
      error: { code: "qr_risk_acceptance_required" },
    });
    expect(mocks.listSessions).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.deleteSession).not.toHaveBeenCalled();
    expect(mocks.inseridas).toEqual([]);
    expect(mocks.atualizadas).toEqual([]);
  });

  it("aceite gravado para esta pessoa, organização e hash atual libera o pareamento (200)", async () => {
    definirConfiguracao(true);
    registrarAceiteNoLog();

    const resposta = await parearVoz(pedidoDePareamento());

    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toMatchObject({
      wacallsSessionId: "sessao-voz",
    });
    expect(mocks.listSessions).toHaveBeenCalledTimes(1);
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("aceite de outra pessoa, de outra organização ou de outra versão do texto NÃO libera", async () => {
    definirConfiguracao(true);
    registrarAceiteNoLog({ actor_user_id: OUTRO_USUARIO });
    registrarAceiteNoLog({ organization_id: "99999999-9999-4999-8999-999999999999" });
    registrarAceiteNoLog({ metadata: { texto_aceito: OUTRO_TEXTO, texto_hash: OUTRO_HASH } });

    expect((await parearVoz(pedidoDePareamento())).status).toBe(409);
    expect(mocks.createSession).not.toHaveBeenCalled();

    registrarAceiteNoLog();
    expect((await parearVoz(pedidoDePareamento())).status).toBe(200);
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("configuração que não pôde ser lida fecha com 503 e não pareia", async () => {
    leituraDaConfiguracaoFalha = true;

    const resposta = await parearVoz(pedidoDePareamento());

    expect(resposta.status).toBe(503);
    expect(await resposta.json()).toMatchObject({ error: { code: "unavailable" } });
    expect(resposta.headers.get("cache-control")).toContain("no-store");
    expect(mocks.listSessions).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("exigir desligado: fluxo antigo, pareia sem aceite nem auditoria de aceite", async () => {
    definirConfiguracao(false);

    const resposta = await parearVoz(pedidoDePareamento());

    expect(resposta.status).toBe(200);
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "voice.session_pair_started" }),
    );
    expect(mocks.audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "voice.qr_risk_accepted" }),
    );
  });
});

describe("rotas de registro do aceite da voz", () => {
  it("valida o hash contra o texto publicado, grava voice.qr_risk_accepted e relê a auditoria", async () => {
    definirConfiguracao(true);

    const resposta = await aceitarRisco(pedidoDeAceite());

    expect(resposta.status).toBe(200);
    expect(resposta.headers.get("cache-control")).toContain("no-store");
    expect(await resposta.json()).toMatchObject({
      data: { registrado: true, texto_hash: HASH },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "voice.qr_risk_accepted",
        actorUserId: USER,
        organizationId: ORG,
        resourceType: "organization",
        resourceId: ORG,
        metadata: expect.objectContaining({
          texto_aceito: TEXTO,
          texto_hash: HASH,
          organization_id: ORG,
        }),
      }),
    );
    expect(
      auditorias.some(
        (linha) =>
          linha.action === "voice.qr_risk_accepted" &&
          linha.actor_user_id === USER &&
          linha.organization_id === ORG &&
          linha.resource_type === "organization" &&
          linha.resource_id === ORG,
      ),
    ).toBe(true);
  });

  it("recusa hash de versão diferente do texto publicado e não grava auditoria", async () => {
    definirConfiguracao(true, TEXTO);

    const resposta = await aceitarRisco(pedidoDeAceite({ texto_hash: OUTRO_HASH }));

    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({
      error: { code: "qr_risk_text_changed", details: { texto_hash: HASH } },
    });
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(auditorias).toEqual([]);
  });

  it("com a exigência desligada recusa o aceite e não grava nada", async () => {
    definirConfiguracao(false);

    const resposta = await aceitarRisco(pedidoDeAceite());

    expect(resposta.status).toBe(409);
    expect(await resposta.json()).toMatchObject({
      error: { code: "qr_risk_not_required" },
    });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("sem conseguir ler a configuração responde 503 e não grava aceite", async () => {
    leituraDaConfiguracaoFalha = true;

    const resposta = await aceitarRisco(pedidoDeAceite());

    expect(resposta.status).toBe(503);
    expect(await resposta.json()).toMatchObject({ error: { code: "unavailable" } });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("se a auditoria não gravou, falha em vez de liberar o pareamento", async () => {
    definirConfiguracao(true);
    mocks.audit.mockResolvedValue(undefined);

    const resposta = await aceitarRisco(pedidoDeAceite());

    expect(resposta.status).toBe(500);
    expect(await resposta.json()).toMatchObject({ error: { code: "audit_failed" } });
  });

  it("corpo com hash malformado é 400 e não grava", async () => {
    definirConfiguracao(true);

    const resposta = await aceitarRisco(pedidoDeAceite({ texto_hash: "curto" }));

    expect(resposta.status).toBe(400);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
