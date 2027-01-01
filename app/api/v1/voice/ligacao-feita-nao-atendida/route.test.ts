// @vitest-environment node
/**
 * POST /api/v1/voice/ligacao-feita-nao-atendida — um sistema de voz de fora do
 * CRM avisa que a ligação que ele fez não foi atendida.
 *
 * O que se mede (dublê, não banco): o que a rota DECIDE. Quem entra (só token
 * de servidor; a sessão é recusada), o que é aceito no corpo, de onde vem a
 * organização (do token, nunca do corpo), quando publica e quando não, e o que
 * responde a quem repete o aviso.
 *
 * A gravação em si e a idempotência pelo índice único estão em
 * `lib/voip/evento-de-ligacao-feita-nao-atendida.test.ts`.
 *
 * SABOTAGENS:
 *  - tirar o `if (authz.via !== "token")` deixa vermelho o caso da sessão;
 *  - tirar o `if (!contato)` deixa vermelho o caso do número sem ficha (a rota
 *    passaria a ler `contato.id` de nulo);
 *  - tirar o `|| contato.is_personal` deixa vermelho o caso do contato pessoal
 *    (ele passaria a publicar em vez de responder o 404 de número sem ficha).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { encontrarContatoPorTelefoneComBloqueio } from "@/lib/channels/contato-por-telefone";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { publicarLigacaoFeitaNaoAtendida } from "@/lib/voip/evento-de-ligacao-feita-nao-atendida";

import { POST } from "./route";

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefoneComBloqueio: vi.fn(),
}));
vi.mock("@/lib/voip/evento-de-ligacao-feita-nao-atendida", () => ({
  publicarLigacaoFeitaNaoAtendida: vi.fn(),
}));

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "bbbbbbbb-0000-4000-8000-000000000002";
const CONTATO = "aaaaaaaa-5555-4000-8000-000000000009";
const TOKEN = "aaaaaaaa-7777-4000-8000-000000000001";
const CORPO = {
  phone_e164: "+15551234567",
  call_id: "chamada-externa-42",
  ended_at: "2026-12-17T14:05:00Z",
};

function authzDeToken() {
  return {
    ok: true as const,
    organizationId: ORG,
    actor: { type: "api_token" as const, id: TOKEN, role: "agent" as const },
    supabase: {} as SupabaseClient,
    idioma: "pt-BR" as const,
    via: "token" as const,
    scopes: ["mcp:write"],
    apiTokenId: TOKEN,
  };
}

function authzDeSessao() {
  return {
    ...authzDeToken(),
    actor: { type: "user" as const, id: "aaaaaaaa-3333-4000-8000-000000000003", role: "agent" as const },
    via: "session" as const,
    scopes: undefined,
    apiTokenId: undefined,
  };
}

function requisicao(corpo: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/voice/ligacao-feita-nao-atendida", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer dsk_teste" },
    body: JSON.stringify(corpo),
  });
}

const mResolve = vi.mocked(resolveAuthDual);
const mTeto = vi.mocked(tetoDeEscritaDoToken);
const mSuporte = vi.mocked(requireSupportWrite);
const mContato = vi.mocked(encontrarContatoPorTelefoneComBloqueio);
const mPublicar = vi.mocked(publicarLigacaoFeitaNaoAtendida);

const FICHA = { id: CONTATO, phone_number: "+15551234567", is_blocked: false, is_personal: false };

beforeEach(() => {
  vi.clearAllMocks();
  mSuporte.mockResolvedValue(null);
  mTeto.mockResolvedValue(null);
  mResolve.mockResolvedValue(authzDeToken());
  mContato.mockResolvedValue(FICHA);
  mPublicar.mockResolvedValue("publicado");
});

describe("quem pode avisar", () => {
  it("sem credencial válida, a resposta do auth volta e nada é lido nem publicado", async () => {
    mResolve.mockResolvedValue({ ok: false, response: fail("unauthenticated", "Unauthenticated.", 401) });

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(401);
    expect(mContato).not.toHaveBeenCalled();
    expect(mPublicar).not.toHaveBeenCalled();
  });

  it("⭐ a sessão do navegador é recusada: ninguém na tela faz uma ligação não atendida", async () => {
    mResolve.mockResolvedValue(authzDeSessao());

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(403);
    expect(mPublicar).not.toHaveBeenCalled();
  });

  it("pede token de servidor com escopo de escrita", async () => {
    await POST(requisicao(CORPO));
    expect(mResolve).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "mcp:write", role: "agent" }),
    );
  });

  it("o teto de escrita do token recusa antes de qualquer leitura", async () => {
    mTeto.mockResolvedValue(fail("rate_limited", "Too many requests.", 429));

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(429);
    expect(mContato).not.toHaveBeenCalled();
  });
});

describe("o que o corpo pode trazer", () => {
  it.each([
    ["telefone fora do E.164", { ...CORPO, phone_e164: "5551234567" }],
    ["call_id vazio", { ...CORPO, call_id: "   " }],
    ["hora sem fuso", { ...CORPO, ended_at: "2026-12-17 14:05" }],
    ["campo a mais (organização no corpo)", { ...CORPO, organization_id: OUTRA_ORG }],
  ])("recusa %s com 422 e não publica", async (_caso, corpo) => {
    const res = await POST(requisicao(corpo));

    expect(res.status).toBe(422);
    expect(mPublicar).not.toHaveBeenCalled();
  });
});

describe("quando publica", () => {
  it("⭐ acha o contato pelo telefone NA ORGANIZAÇÃO DO TOKEN e publica com o call_id", async () => {
    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(200);
    expect(mContato).toHaveBeenCalledWith(expect.anything(), ORG, "+15551234567");
    expect(mPublicar).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      contactId: CONTATO,
      callId: "chamada-externa-42",
      endedAt: "2026-12-17T14:05:00Z",
    });
    const corpo = (await res.json()) as { data: Record<string, unknown> };
    expect(corpo.data).toEqual({ publicado: true, ja_publicado: false, contact_id: CONTATO });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "voice.outbound_unanswered_reported",
        actorApiTokenId: TOKEN,
        organizationId: ORG,
        resourceId: CONTATO,
        metadata: { call_id: "chamada-externa-42" },
      }),
    );
  });

  it("⭐ o mesmo aviso de novo responde igual, com ja_publicado, e não audita de novo", async () => {
    mPublicar.mockResolvedValue("ja_publicado");

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Record<string, unknown> };
    expect(corpo.data).toEqual({ publicado: true, ja_publicado: true, contact_id: CONTATO });
    expect(audit).not.toHaveBeenCalled();
  });

  it("número sem ficha na organização: 404 e nada publicado (a rota não cria contato)", async () => {
    mContato.mockResolvedValue(null);

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(404);
    expect(mPublicar).not.toHaveBeenCalled();
  });

  it("contato pessoal: o mesmo 404 do número sem ficha, sem publicar e sem o id", async () => {
    mContato.mockResolvedValue({ ...FICHA, is_personal: true });
    const pessoal = await POST(requisicao(CORPO));
    mContato.mockResolvedValue(null);
    const semFicha = await POST(requisicao(CORPO));

    expect(pessoal.status).toBe(404);
    expect(mPublicar).not.toHaveBeenCalled();
    const corpoPessoal = (await pessoal.json()) as Record<string, unknown>;
    const corpoSemFicha = (await semFicha.json()) as Record<string, unknown>;
    // O corpo é só `{ error }`; o id do pedido vai no header. Igual ao do
    // número sem ficha, a resposta não diz que a ficha existe.
    expect(corpoPessoal).toEqual(corpoSemFicha);
    expect(JSON.stringify(corpoPessoal)).not.toContain(CONTATO);
  });

  it("contato bloqueado: 200 sem publicar, com o motivo", async () => {
    mContato.mockResolvedValue({ ...FICHA, is_blocked: true });

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(200);
    expect(mPublicar).not.toHaveBeenCalled();
    const corpo = (await res.json()) as { data: Record<string, unknown> };
    expect(corpo.data).toEqual({ publicado: false, motivo: "contato_bloqueado", contact_id: CONTATO });
  });

  it("falha do banco ao publicar: 500, para o sistema de voz tentar de novo", async () => {
    mPublicar.mockResolvedValue("falhou");

    const res = await POST(requisicao(CORPO));

    expect(res.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });
});
