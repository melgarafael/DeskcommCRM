/**
 * A anotação do agente na memória da organização vale depois que uma pessoa aprova.
 *
 * Percorre o caminho inteiro sobre o mesmo banco falso: a ferramenta que anota, a
 * ferramenta que lê, a rota que a tela usa e a rota que aprova ou descarta.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as rotaMemoria from "@/app/api/v1/ai/memory/route";
import * as rotaEntrada from "@/app/api/v1/ai/memory/entries/[id]/route";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { crmGetOrgMemory, crmSaveOrgMemory } from "@/lib/mcp/tools/evolucao";
import type { McpContext } from "@/lib/mcp/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { criarClienteAdminFalso } from "@/tests/unit/helpers/cliente-admin-falso";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DA_EQUIPE = {
  id: "c1000000-0000-4000-8000-000000000001",
  organization_id: ORG,
  title: "Da equipe",
  body: "Chame o cliente pelo nome.",
  source: "manual",
  status: "active",
  valid_until: null,
};
const PENDENTE_DE_OUTRA = {
  ...DA_EQUIPE,
  id: "c1000000-0000-4000-8000-000000000002",
  organization_id: OUTRA,
  source: "agent",
  status: "proposed",
};

function novoBanco() {
  return criarClienteAdminFalso({
    orgDona: ORG,
    linhas: {
      organizations: [{ id: ORG, timezone: "America/Sao_Paulo", locale: "pt-BR" }],
      org_memory_entries: [{ ...DA_EQUIPE }, { ...PENDENTE_DE_OUTRA }],
      org_memory_pointers: [],
      org_memory_versions: [],
      agent_inbox_items: [],
    },
  });
}
let banco: ReturnType<typeof novoBanco>;
let ctx: McpContext;

const avisos = () => banco.linhas.agent_inbox_items ?? [];

async function anotar(titulo: string) {
  return (await crmSaveOrgMemory.handler({ titulo, corpo: "A loja entrega aos sábados." }, ctx)) as {
    anotacao: { id: string; status: string };
    pendente_de_aprovacao: boolean;
  };
}
async function lidasPeloAgente() {
  const r = (await crmGetOrgMemory.handler({ limite: 20 }, ctx)) as { anotacoes: Array<{ title: string }> };
  return r.anotacoes.map((a) => a.title).sort();
}
function decidir(id: string, status: "active" | "archived") {
  return rotaEntrada.PATCH(
    new NextRequest(`http://localhost/api/v1/ai/memory/entries/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  banco = novoBanco();
  ctx = { organizationId: ORG, supabase: banco.cliente } as unknown as McpContext;
  vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
  vi.mocked(createClient).mockResolvedValue(banco.cliente as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "11111111-1111-4111-8111-111111111111", idioma: "pt-BR" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  } as never);
});

describe("anotação do agente na memória da organização", () => {
  it("nasce pendente, a ferramenta diz isso e nenhum agente a lê", async () => {
    const r = await anotar("Entrega aos sábados");
    expect(r.pendente_de_aprovacao).toBe(true);
    expect(r.anotacao.status).toBe("proposed");
    expect(await lidasPeloAgente()).toEqual(["Da equipe"]);
  });

  it("a rota da tela traz a pendente da própria organização", async () => {
    await anotar("Entrega aos sábados");
    const res = await rotaMemoria.GET(new NextRequest("http://localhost/api/v1/ai/memory"));
    const { data } = (await res.json()) as { data: { entries: Array<{ title: string; status: string }> } };
    expect(data.entries.map((e) => [e.title, e.status])).toEqual([
      ["Da equipe", "active"],
      ["Entrega aos sábados", "proposed"],
    ]);
  });

  it("aprovar faz os agentes lerem; descartar, não", async () => {
    const a = await anotar("Entrega aos sábados");
    const b = await anotar("Entrega aos domingos");
    expect((await decidir(a.anotacao.id, "active")).status).toBe(200);
    expect((await decidir(b.anotacao.id, "archived")).status).toBe(200);
    expect(await lidasPeloAgente()).toEqual(["Da equipe", "Entrega aos sábados"]);
  });

  it("a rota que aprova pede gerente", async () => {
    const a = await anotar("Entrega aos sábados");
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) } as never);
    expect((await decidir(a.anotacao.id, "active")).status).toBe(403);
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("manager");
    expect(await lidasPeloAgente()).toEqual(["Da equipe"]);
  });

  it("a Central tem um aviso só, sem citar a anotação, e ele se resolve com a última decisão", async () => {
    const a = await anotar("Entrega aos sábados");
    const b = await anotar("Entrega aos domingos");
    expect(avisos()).toHaveLength(1);
    expect(avisos()[0]).toMatchObject({
      organization_id: ORG,
      kind: "other",
      ref_kind: "org_memory_entry",
      ref_id: a.anotacao.id,
    });
    expect(JSON.stringify(avisos()[0])).not.toContain("sábados");

    await decidir(a.anotacao.id, "active");
    expect(avisos()[0]?.status).toBe("open");
    await decidir(b.anotacao.id, "archived");
    expect(avisos()[0]?.status).toBe("resolved");
  });

  it("aviso que não abre não derruba a anotação", async () => {
    const semCentral = {
      from: (tabela: string) => {
        if (tabela === "agent_inbox_items") throw new Error("indisponível");
        return (banco.cliente as unknown as { from: (t: string) => unknown }).from(tabela);
      },
    };
    ctx = { organizationId: ORG, supabase: semCentral } as unknown as McpContext;
    expect((await anotar("Entrega aos sábados")).pendente_de_aprovacao).toBe(true);
  });
});

describe("a empresa que desligou a aprovação das anotações", () => {
  const escolher = (valor: unknown) => {
    banco.linhas.organizations![0]!.settings = { memoria_da_ia: { aprovar_anotacoes_do_agente: valor } };
  };

  it("a anotação nova vale na hora, sem aviso, e a ferramenta diz isso", async () => {
    escolher(false);
    const r = await anotar("Entrega aos sábados");
    expect(r.pendente_de_aprovacao).toBe(false);
    expect(r.anotacao.status).toBe("active");
    expect(await lidasPeloAgente()).toEqual(["Da equipe", "Entrega aos sábados"]);
    expect(avisos()).toEqual([]);
  });

  it("a troca não mexe no que já existe: a pendente segue pendente e a ativa segue ativa", async () => {
    await anotar("Primeira regra");
    escolher(false);
    await anotar("Segunda regra");
    expect(await lidasPeloAgente()).toEqual(["Da equipe", "Segunda regra"]);
    expect(avisos()[0]?.status).toBe("open");
    escolher(true);
    expect((await anotar("Terceira regra")).pendente_de_aprovacao).toBe(true);
    expect(await lidasPeloAgente()).toEqual(["Da equipe", "Segunda regra"]);
  });

  it("valor de outro tipo é ligada", async () => {
    escolher("false");
    expect((await anotar("Entrega aos sábados")).anotacao.status).toBe("proposed");
  });

  it.each([
    ["erro", () => ({ data: null, error: { message: "indisponível" } })],
    ["exceção", () => { throw new Error("indisponível"); }],
  ])("leitura com %s: a anotação espera aprovação", async (_nome, responder) => {
    escolher(false);
    const cliente = banco.cliente as unknown as { from: (t: string) => unknown };
    const semOpcao = {
      from: (tabela: string) => {
        if (tabela !== "organizations") return cliente.from(tabela);
        const cadeia = { select: () => cadeia, eq: () => cadeia, maybeSingle: async () => responder() };
        return cadeia;
      },
    };
    ctx = { organizationId: ORG, supabase: semOpcao } as unknown as McpContext;
    expect((await anotar("Entrega aos sábados")).pendente_de_aprovacao).toBe(true);
  });
});
