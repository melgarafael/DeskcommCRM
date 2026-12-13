/**
 * A ROTA QUE A GRADE PERGUNTA — e as três decisões que ela não pode errar.
 *
 * 1. **A pergunta é do BANCO.** A rota chama `fn_agenda_bloqueios_do_servico`
 *    (migration 9704), a mesma leitura que o motor usa para o ocupado das
 *    "Agendas que bloqueiam este serviço". Refazer a conta em TypeScript criaria
 *    a segunda regra que a issue pediu para não existir: a tela diria "livre" no
 *    dia em que a IA responde "bloqueado".
 * 2. **A sessão é quem lê.** `createAdminClient` contornaria a RLS/guarda da
 *    própria função — quem não é da organização passaria a ver a agenda alheia.
 * 3. **Falha não vira lista vazia.** Lista vazia significa "nada bloqueado", e a
 *    grade desenharia o dia livre. Erro tem de ser erro.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  rpc: vi.fn(),
  criarClientDeSessao: vi.fn(),
  criarClientAdmin: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/supabase/server", () => ({ createClient: deps.criarClientDeSessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.criarClientAdmin }));

const ORG = "11111111-1111-4111-8111-111111111111";
const DE = "2026-11-01T00:00:00.000Z";
const ATE = "2026-11-08T00:00:00.000Z";

const LINHA = {
  id: "b1",
  tipo: "recurso",
  nome: "Laser CO2 portátil",
  fonte: null,
  motivo: "Locado",
  comeca: "2026-11-05T13:00:00+00:00",
  termina: "2026-11-05T15:00:00+00:00",
};

function req(url = `http://localhost/api/v1/agenda/servicos/bloqueios?de=${DE}&ate=${ATE}`) {
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "viewer" },
  });
  deps.criarClientAdmin.mockReturnValue({});
  deps.criarClientDeSessao.mockResolvedValue({ rpc: deps.rpc });
  deps.rpc.mockResolvedValue({ data: [LINHA], error: null });
});

describe("#5852 GET /api/v1/agenda/servicos/bloqueios", () => {
  it("pergunta ao banco pelo recorte da grade, com a organização da sessão", async () => {
    const { GET } = await import("./route");
    const r = await GET(req());
    const corpo = (await r.json()) as { data: unknown[] };

    expect(deps.rpc).toHaveBeenCalledWith("fn_agenda_bloqueios_do_servico", {
      p_org: ORG,
      p_de: DE,
      p_ate: ATE,
    });
    expect(r.status).toBe(200);
    expect(corpo.data).toEqual([LINHA]);
  });

  it("usa o client de SESSÃO — o admin contornaria a guarda da função", async () => {
    const { GET } = await import("./route");
    await GET(req());
    expect(deps.criarClientDeSessao).toHaveBeenCalled();
    expect(deps.criarClientAdmin).not.toHaveBeenCalled();
  });

  it("sem `de`/`ate` não vai ao banco: a grade sempre pergunta por uma janela", async () => {
    const { GET } = await import("./route");
    const semJanela = await GET(req("http://localhost/api/v1/agenda/servicos/bloqueios"));
    expect(semJanela.status).toBe(422);

    const invertida = await GET(
      req(`http://localhost/api/v1/agenda/servicos/bloqueios?de=${ATE}&ate=${DE}`),
    );
    expect(invertida.status).toBe(422);
    expect(deps.rpc).not.toHaveBeenCalled();
  });

  it("42501 da guarda vira 403, nunca lista vazia", async () => {
    deps.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "service_forbidden" },
    });
    const { GET } = await import("./route");
    expect((await GET(req())).status).toBe(403);
  });

  it("falha de leitura vira 500 — lista vazia faria a grade desenhar o dia livre", async () => {
    deps.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    const { GET } = await import("./route");
    expect((await GET(req())).status).toBe(500);
  });

  it("resposta fora do contrato vira 500, e não faixa desenhada com lixo", async () => {
    deps.rpc.mockResolvedValue({ data: [{ ...LINHA, tipo: "ferias" }], error: null });
    const { GET } = await import("./route");
    expect((await GET(req())).status).toBe(500);
  });
});
