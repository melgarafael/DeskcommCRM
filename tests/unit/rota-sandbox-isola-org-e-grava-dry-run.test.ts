import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  support: vi.fn(async () => null),
  preview: vi.fn(),
  audit: vi.fn(async () => undefined),
  admin: vi.fn(),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
// #2052: a rota passa pelo `resolveAuthDual`, que no ramo de sessão cria o
// cliente de servidor (`cookies()`), e este teste não tem escopo de request.
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/agent-engine/agent/sandbox", () => ({ testAgentVersion: mocks.preview }));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: () => ({}) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { POST } from "@/app/api/v1/ai/agents/[id]/versions/[vid]/test/route";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const VERSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RUN = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CONTATO = "99999999-9999-4999-8999-999999999999";

/** Dublê fechado: qualquer escrita fora de ai_agent_runs lança erro. */
function bancoDaRota(orgDaVersao: string, orgDoContato = ORG) {
  const inserts: Array<Record<string, unknown>> = [];
  const updates: Array<{ dados: Record<string, unknown>; filtros: Record<string, unknown> }> = [];
  const leituras: Array<Record<string, unknown>> = [];
  const admin = {
    from(table: string) {
      if (table === "contacts") {
        const filtros: Record<string, unknown> = {};
        const q = {
          select: () => q,
          eq: (k: string, v: unknown) => {
            filtros[k] = v;
            return q;
          },
          maybeSingle: async () => ({
            data:
              filtros.organization_id === orgDoContato && filtros.id === CONTATO
                ? {
                    id: CONTATO,
                    name: "Contato do banco",
                    phone_number: "5511999990000",
                    is_blocked: false,
                    is_anonymized: false,
                    kind: "person",
                  }
                : null,
            error: null,
          }),
        };
        return q;
      }
      if (table === "ai_agent_versions") {
        const filtros: Record<string, unknown> = {};
        const consulta = {
          select: () => consulta,
          eq(coluna: string, valor: unknown) { filtros[coluna] = valor; return consulta; },
          async maybeSingle() {
            leituras.push({ ...filtros });
            const achou = filtros.id === VERSION && filtros.agent_id === AGENT && filtros.organization_id === orgDaVersao;
            return { data: achou ? { id: VERSION, agent_id: AGENT, organization_id: orgDaVersao, channel_session_id: null } : null, error: null };
          },
        };
        return consulta;
      }
      if (table !== "ai_agent_runs") throw new Error(`Escrita ou leitura inesperada: ${table}`);
      return {
        insert(dados: Record<string, unknown>) {
          inserts.push(dados);
          return { select: () => ({ single: async () => ({ data: { id: RUN }, error: null }) }) };
        },
        update(dados: Record<string, unknown>) {
          const filtros: Record<string, unknown> = {};
          const consulta = {
            eq(coluna: string, valor: unknown) { filtros[coluna] = valor; return consulta; },
            then(resolve: (v: { error: null }) => void) {
              updates.push({ dados, filtros: { ...filtros } });
              resolve({ error: null });
            },
          };
          return consulta;
        },
      };
    },
  };
  return { admin, inserts, updates, leituras };
}

function requisicao(extra = {}) {
  return new NextRequest("http://localhost/api/v1/ai/agents/test", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sample_message: "Mensagem de teste", ...extra }),
  });
}
const ctx = { params: Promise.resolve({ id: AGENT, vid: VERSION }) };

describe("POST de teste do agente: isolamento e efeitos explícitos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRole.mockResolvedValue({
      ok: true, user: { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", idioma: "pt-BR" },
      org: { orgId: ORG, role: "admin" },
    });
    // #2490: o resultado do motor traz `midia` (a preparação das fotos do
    // produto que a resposta usaria) — o dublê espelha a forma real.
    // #4129: e `materiais`, pela mesma razão (o material da empresa que a
    // resposta usaria), com o mesmo desfecho: pendência reprova o teste.
    mocks.preview.mockResolvedValue({
      candidates: [{ body: "Olá!" }],
      proposals: [],
      trace: [],
      midia: [],
      materiais: [],
    });
  });

  it("recusa contato de outra organização antes de criar run ou chamar modelo", async () => {
    const db = bancoDaRota(ORG, OUTRA_ORG);
    mocks.admin.mockReturnValue(db.admin);
    expect((await POST(requisicao({ contact_id: CONTATO }), ctx)).status).toBe(404);
    expect(db.inserts).toHaveLength(0);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("usa contato do banco somente na prévia e registra o run como dry-run", async () => {
    const db = bancoDaRota(ORG);
    mocks.admin.mockReturnValue(db.admin);
    expect((await POST(requisicao({ contact_id: CONTATO }), ctx)).status).toBe(200);
    expect(db.inserts[0]).toMatchObject({
      contact_id: CONTATO,
      is_dry_run: true,
      conversation_id: null,
    });
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        authorizedContact: { id: CONTATO, name: "Contato do banco", phone_number: "5511999990000" },
      }),
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_agent.tested",
        metadata: expect.objectContaining({ dry_run: true, contact_id: CONTATO }),
      }),
    );
  });
  it.each([
    ["contato inexistente", { contact_id: "12345678-1234-4234-8234-123456789012" }, 404],
    ["contato e amostra juntos", { contact_id: CONTATO, sample_contact: { name: "Maria" } }, 422],
  ])("recusa %s sem criar run nem chamar o modelo", async (_caso, extra, status) => {
    const db = bancoDaRota(ORG);
    mocks.admin.mockReturnValue(db.admin);
    expect((await POST(requisicao(extra), ctx)).status).toBe(status);
    expect(db.inserts).toHaveLength(0);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
  it("recusa versão de outra organização antes de criar run ou chamar modelo", async () => {
    const db = bancoDaRota(OUTRA_ORG);
    mocks.admin.mockReturnValue(db.admin);
    const resposta = await POST(requisicao(), ctx);
    expect(resposta.status).toBe(404);
    expect(db.leituras).toEqual([{ id: VERSION, organization_id: ORG, agent_id: AGENT }]);
    expect(db.inserts).toHaveLength(0);
    expect(db.updates).toHaveLength(0);
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it("grava somente run dry-run sem contato ou mensagem e passa a org ao motor", async () => {
    const db = bancoDaRota(ORG);
    mocks.admin.mockReturnValue(db.admin);
    const resposta = await POST(requisicao(), ctx);
    expect(resposta.status).toBe(200);
    expect(db.leituras).toEqual([{ id: VERSION, organization_id: ORG, agent_id: AGENT }]);
    expect(db.inserts).toEqual([expect.objectContaining({
      organization_id: ORG, agent_id: AGENT, agent_version_id: VERSION,
      is_dry_run: true, conversation_id: null, contact_id: null,
      inbound_message_id: null, outbound_message_id: null, status: "running",
    })]);
    expect(db.updates).toEqual([{ dados: expect.objectContaining({ status: "completed" }), filtros: { organization_id: ORG, id: RUN } }]);
    expect(mocks.preview).toHaveBeenCalledOnce();
    expect(mocks.preview).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      organizationId: ORG, agentId: AGENT, versionId: VERSION, runId: RUN,
      sampleMessage: "Mensagem de teste", channelId: null,
    }));
  });

  it("candidato com a mídia pendente sai como teste BLOQUEADO (#2490)", async () => {
    // Um send_message que falhou a foto e outro, sem produto_codigo, que gerou
    // candidato: a tela não pode aprovar o teste com a foto por preparar.
    mocks.preview.mockResolvedValue({
      candidates: [{ body: "Segue a foto" }],
      proposals: [],
      trace: [],
      midia: [{
        codigo: "IP15", produtoResolvido: true, fotosCadastradas: 1, fotosPreparadas: 0, anexos: [],
        falha: { code: "midia_nao_preparada", message: "x" },
      }],
      materiais: [],
    });
    const db = bancoDaRota(ORG);
    mocks.admin.mockReturnValue(db.admin);
    const resposta = await POST(requisicao(), ctx);
    expect(resposta.status).toBe(200);
    const { data } = (await resposta.json()) as { data: { status: string; guardrails: { passou: boolean } } };
    expect(data.status).toBe("blocked");
    expect(data.guardrails.passou).toBe(false);
  });

  it("candidato com o MATERIAL da empresa pendente também sai BLOQUEADO (#4129)", async () => {
    // A mesma régua do #2490 para o arquivo da empresa: `material_id` que o
    // dry-run não conseguiu preparar não pode sair da tela como teste aprovado.
    mocks.preview.mockResolvedValue({
      candidates: [{ body: "Segue o catálogo" }],
      proposals: [],
      trace: [],
      midia: [],
      materiais: [{
        materialId: "11111111-2222-4333-8444-555555555555",
        nome: null,
        anexo: null,
        falha: { code: "material_nao_copiado", message: "x" },
      }],
    });
    const db = bancoDaRota(ORG);
    mocks.admin.mockReturnValue(db.admin);
    const resposta = await POST(requisicao(), ctx);
    expect(resposta.status).toBe(200);
    const { data } = (await resposta.json()) as {
      data: { status: string; materiais: Array<{ falha?: { code: string } }> };
    };
    // `guardrails.passou` mede o TEXTO e a mídia do produto
    // (`avaliarRespostaDeTeste`); o material não entra nessa régua — quem reprova
    // o teste é o `status`, e é ele que a tela lê como "não aprovado".
    expect(data.status).toBe("blocked");
    expect(data.materiais[0]?.falha?.code).toBe("material_nao_copiado");
  });
});
