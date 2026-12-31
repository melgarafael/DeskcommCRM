/**
 * OS CANDIDATOS DA PRÓXIMA AÇÃO SÓ DE QUEM TEM PROPOSTA (#4321).
 *
 * O quadro lia, para o funil inteiro, os negócios abertos de CADA contato — uma
 * consulta de `crm_leads` a cada 100 contatos — para rotear propostas que quase
 * nenhum contato tem. O roteador só olha os contatos que estão em `lead_state`
 * com `next_action`; é deles, e só deles, que a rota passa a pedir candidatos.
 *
 * O que NÃO muda: os candidatos continuam sendo os da organização inteira, e não
 * os deste funil.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    idioma: "pt-BR",
  })),
}));

import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { ORG_ID, PIPE, etapa, funilRow, makeDb, negocio } from "@/tests/helpers/stages-db-double";

const contato = (i: number) => `c${String(i).padStart(3, "0")}`;

function montar(opts: { comProposta: number[]; outrosNegocios?: ReturnType<typeof negocio>[] }) {
  const leads = Array.from({ length: 150 }, (_, i) =>
    negocio(`n${String(i).padStart(3, "0")}`, "e1", {
      status: "open",
      position_in_stage: i * 10,
      contact_id: contato(i),
    }),
  );
  const db = makeDb({
    pipelines: [funilRow({ id: PIPE, name: "Pedidos", settings: { fields: [] } })],
    stages: [etapa({ id: "e1", name: "Novo", position: 1000 })],
    leads: [...leads, ...(opts.outrosNegocios ?? [])],
  });
  const tabelas = db.tabelas as unknown as Record<string, Array<Record<string, unknown>>>;
  tabelas.lead_state = leads.map((l, i) => ({
    organization_id: ORG_ID,
    contact_id: l.contact_id,
    next_action: opts.comProposta.includes(i) ? "Ligar amanhã" : null,
    next_action_seq: 1,
    updated_at: "2026-12-01T10:00:00Z",
  }));
  tabelas.agent_inbox_items = [];

  // Captura os `.in("contact_id", …)` pedidos a `crm_leads`.
  const candidatos: unknown[][] = [];
  const real = db.client as unknown as { from: (t: string) => object; rpc: unknown; auth: unknown };
  vi.mocked(createClient).mockResolvedValue({
    rpc: real.rpc,
    auth: real.auth,
    from(tabela: string) {
      if (tabela === "agent_inbox_items") throw new Error("a sessão não escreve na Central");
      const alvo = real.from(tabela);
      const soma: unknown = new Proxy(alvo, {
        get(obj, prop) {
          const valor = Reflect.get(obj, prop);
          if (typeof valor !== "function") return valor;
          return (...args: unknown[]) => {
            if (tabela === "crm_leads" && prop === "in" && args[0] === "contact_id") {
              candidatos.push(args[1] as unknown[]);
            }
            const r = (valor as (...a: unknown[]) => unknown).apply(obj, args);
            return r === obj ? soma : r;
          };
        },
      });
      return soma as never;
    },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue(real as never);
  return { candidatos, avisos: tabelas.agent_inbox_items! };
}

async function lerQuadro() {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/board`), {
    params: Promise.resolve({ id: PIPE }),
  });
  const corpo = (await res.json()) as {
    data: { leads: Array<{ id: string; next_action?: { label: string } }> };
  };
  const comAcao = corpo.data.leads.filter((l) => l.next_action).map((l) => l.id);
  return { status: res.status, comAcao };
}

describe("GET /board — candidatos da próxima ação (#4321)", () => {
  it("⭐ 150 contatos e 2 propostas: pede candidatos só dos 2, e a ação chega aos cards", async () => {
    const { candidatos } = montar({ comProposta: [7, 140] });
    const { status, comAcao } = await lerQuadro();

    expect(status).toBe(200);
    expect(candidatos).toEqual([[contato(7), contato(140)]]);
    expect(comAcao).toEqual(["n007", "n140"]);
  });

  it("sem proposta nenhuma, não pede candidato nenhum", async () => {
    const { candidatos } = montar({ comProposta: [] });
    const { status, comAcao } = await lerQuadro();

    expect(status).toBe(200);
    expect(candidatos).toEqual([]);
    expect(comAcao).toEqual([]);
  });

  it("o candidato de OUTRO funil continua contando: com dois abertos, ninguém recebe a proposta e o servidor abre o aviso", async () => {
    const { avisos } = montar({
      comProposta: [7],
      outrosNegocios: [
        negocio("de-outro-funil", "e9", {
          status: "open",
          contact_id: contato(7),
          pipeline_id: "99999999-9999-4999-8999-999999999999",
        }),
      ],
    });
    const { status, comAcao } = await lerQuadro();

    expect(status).toBe(200);
    expect(comAcao).toEqual([]);
    expect(avisos).toEqual([
      expect.objectContaining({ organization_id: ORG_ID, kind: "next_action_ambiguous", ref_id: contato(7) }),
    ]);
  });

  it.each([
    ["support_readonly", 0],
    ["full", 1],
  ])("acompanhamento %s: o quadro abre e grava %i aviso(s)", async (access_mode, quantos) => {
    vi.mocked(loadAuthUser).mockResolvedValueOnce({
      id: "11111111-1111-4111-8111-111111111111",
      idioma: "pt-BR",
      support: { organization_id: ORG_ID, status: "active", access_mode },
    } as never);
    const { avisos } = montar({
      comProposta: [7],
      outrosNegocios: [negocio("segundo", "e1", { status: "open", contact_id: contato(7) })],
    });
    const { status } = await lerQuadro();

    expect(status).toBe(200);
    expect(avisos).toHaveLength(quantos);
  });
});
