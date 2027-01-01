// @vitest-environment node
/**
 * #6721 — O 409 DA REATIVAÇÃO DISTINGUE O PRAZO DO FECHO DO NEGÓCIO.
 *
 * Antes, qualquer proposta `expired` virava "Esta sugestão já foi encerrada pelo
 * prazo". Com o #6718 (gatilho do fecho) e o #6713 (`encerraPropostaDeReativacao`),
 * a proposta também é encerrada quando o negócio fecha. A rota agora lê
 * `decided_at` e `expires_at`: `venceReativacoes` só vence proposta com o prazo
 * no passado e grava `decided_at = now`, então `decided_at < expires_at` é o
 * fecho pelo negócio; caso contrário é o prazo.
 *
 * Antes do prazo há DOIS escritores: o fecho e o RETORNO do cliente (o
 * risk-worker encerra a proposta no ramo `lead_reactivated`, com o negócio
 * ainda aberto). A rota lê o status do negócio para não dizer "o negócio
 * fechou" a quem tem o negócio aberto na frente.
 *
 * As mensagens são de tela e vão pelo dicionário (pt-BR na chave, espanhol
 * em `lib/i18n/dicionario.ts`, inglês e francês nos catálogos).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  banco: null as unknown,
  colunasLidas: [] as string[],
  atualizacoes: [] as Array<Record<string, unknown>>,
  filtrosDoNegocio: [] as Array<[string, unknown]>,
  idioma: "pt-BR" as string,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    supabase: mocks.banco,
    organizationId: ORG,
    actor: { type: "user", id: USER },
    idioma: mocks.idioma,
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

import { POST } from "@/app/api/v1/leads/[id]/reactivation/route";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const LEAD = "00000000-0000-4000-8000-000000000011";
const PROP = "00000000-0000-4000-8000-000000000021";

interface PropostaBanco {
  status: string;
  decided_at: string | null;
  expires_at: string | null;
}

/**
 * PostgREST falso para o caminho do 409: o UPDATE condicional (`status =
 * pending` no WHERE) não acha linha — a proposta já saiu de `pending` — e a
 * releitura devolve a linha existente com o motivo.
 */
function bancoComExiste(
  proposta: PropostaBanco,
  statusDoNegocio: string,
  naoComercialEm: string | null = null,
) {
  return {
    from(tabela: string) {
      if (tabela === "crm_leads") {
        const b: Record<string, unknown> = {
          select: () => b,
          eq: (coluna: string, valor: unknown) => {
            mocks.filtrosDoNegocio.push([coluna, valor]);
            return b;
          },
          maybeSingle: async () => ({ data: { status: statusDoNegocio, nao_comercial_em: naoComercialEm },
            error: null,
          }),
        };
        return b;
      }
      if (tabela !== "crm_lead_reactivations") {
        throw new Error(`tabela inesperada no dublê: ${tabela}`);
      }
      const encadeia = (terminal: () => Promise<{ data: unknown; error: null }>) => {
        const b: Record<string, unknown> = { eq: () => b, maybeSingle: terminal };
        return b;
      };
      return {
        update: (payload: Record<string, unknown>) => {
          mocks.atualizacoes.push(payload);
          const b: Record<string, unknown> = {
            eq: () => b,
            gt: () => b,
            select: () => encadeia(async () => ({ data: null, error: null })),
          };
          return b;
        },
        select: (colunas: string) => {
          mocks.colunasLidas.push(colunas);
          return encadeia(async () => ({ data: proposta, error: null }));
        },
      };
    },
  };
}

async function clicaRetomar(
  proposta: PropostaBanco,
  statusDoNegocio = "won",
  naoComercialEm: string | null = null,
): Promise<{ status: number; body: unknown }> {
  mocks.banco = bancoComExiste(proposta, statusDoNegocio, naoComercialEm);
  const req = new NextRequest(`http://localhost/api/v1/leads/${LEAD}/reactivation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision: "dismiss", proposal_id: PROP }),
  });
  const res = await POST(req, { params: Promise.resolve({ id: LEAD }) });
  return { status: res.status, body: await res.json() };
}

describe("409 da reativação — o texto distingue fecho do negócio de prazo (#6721)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.colunasLidas.length = 0;
    mocks.atualizacoes.length = 0;
    mocks.filtrosDoNegocio.length = 0;
    mocks.idioma = "pt-BR";
  });

  it("proposta encerrada pelo fecho do negócio: diz que o negócio fechou", async () => {
    const { status, body } = await clicaRetomar({
      status: "expired",
      // Fechada ANTES do prazo: quem encerrou foi o movimento do negócio.
      expires_at: "2026-12-01T00:00:00.000Z",
      decided_at: "2026-11-30T12:00:00.000Z",
    });

    expect(status).toBe(409);
    const erro = (body as { error: { code: string; message: string } }).error;
    expect(erro.code).toBe("reactivation_not_pending");
    expect(erro.message).toBe("Esta sugestão já foi encerrada porque o negócio fechou.");
    expect(mocks.colunasLidas[0]).toContain("decided_at");
    expect(mocks.colunasLidas[0]).toContain("expires_at");
  });

  it("proposta encerrada pelo RETORNO do cliente (negócio aberto): não diz que o negócio fechou", async () => {
    const { status, body } = await clicaRetomar(
      {
        status: "expired",
        // O risk-worker encerrou ANTES do prazo, no ramo `lead_reactivated`.
        expires_at: "2026-12-01T00:00:00.000Z",
        decided_at: "2026-11-30T12:00:00.000Z",
      },
      "open",
    );

    expect(status).toBe(409);
    const erro = (body as { error: { code: string; message: string } }).error;
    expect(erro.code).toBe("reactivation_not_pending");
    expect(erro.message).toBe("Esta sugestão já foi encerrada porque o negócio voltou a andar.");
    // A leitura do negócio é da MESMA organização (cliente com RLS, e o filtro explícito).
    expect(mocks.filtrosDoNegocio).toContainEqual(["organization_id", ORG]);
    expect(mocks.filtrosDoNegocio).toContainEqual(["id", LEAD]);
  });

  it.each([
    ["en", "won", "This suggestion has already been closed because the deal was closed."],
    ["en", "open", "This suggestion has already been closed because the deal moved forward again."],
    ["fr", "lost", "Cette suggestion a déjà été clôturée car l'affaire a été clôturée."],
    ["fr", "open", "Cette suggestion a déjà été clôturée car l'affaire est repartie."],
  ])("idioma %s, negócio %s: o motivo sai traduzido", async (idioma, statusDoNegocio, esperado) => {
    mocks.idioma = idioma;
    const { body } = await clicaRetomar(
      {
        status: "expired",
        expires_at: "2026-12-01T00:00:00.000Z",
        decided_at: "2026-11-30T12:00:00.000Z",
      },
      statusDoNegocio,
    );
    expect((body as { error: { message: string } }).error.message).toBe(esperado);
  });

  it.each([
    [
      "pt-BR",
      "Esta sugestão já foi encerrada porque o negócio foi classificado como não comercial.",
    ],
    ["en", "This suggestion has already been closed because the deal was marked as non-commercial."],
    [
      "fr",
      "Cette suggestion a déjà été clôturée car l'affaire a été classée comme non commerciale.",
    ],
  ])("idioma %s, negócio não comercial (#4191): não diz que voltou a andar", async (idioma, esperado) => {
    mocks.idioma = idioma;
    const { status, body } = await clicaRetomar(
      {
        status: "expired",
        expires_at: "2026-12-01T00:00:00.000Z",
        decided_at: "2026-11-30T12:00:00.000Z",
      },
      "open",
      "2026-11-30T12:00:00.000Z",
    );
    expect(status).toBe(409);
    expect((body as { error: { message: string } }).error.message).toBe(esperado);
  });

  it("proposta encerrada pelo prazo: diz que foi o prazo", async () => {
    const { status, body } = await clicaRetomar({
      status: "expired",
      // `venceReativacoes` grava `decided_at = now` depois de `expires_at`.
      expires_at: "2026-12-01T00:00:00.000Z",
      decided_at: "2026-12-01T00:00:05.000Z",
    });

    expect(status).toBe(409);
    const erro = (body as { error: { code: string; message: string } }).error;
    expect(erro.code).toBe("reactivation_not_pending");
    expect(erro.message).toBe("Esta sugestão já foi encerrada pelo prazo.");
  });

  it("proposta decidida por uma pessoa continua dizendo que foi decidida", async () => {
    const { status, body } = await clicaRetomar({
      status: "accepted",
      expires_at: "2026-12-01T00:00:00.000Z",
      decided_at: "2026-11-29T10:00:00.000Z",
    });

    expect(status).toBe(409);
    const erro = (body as { error: { code: string; message: string } }).error;
    expect(erro.message).toBe("Esta sugestão já foi decidida.");
  });
});
