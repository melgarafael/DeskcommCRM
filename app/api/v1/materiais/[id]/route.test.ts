/**
 * PATCH /api/v1/materiais/:id — alterar o material depois de cadastrado (#6078).
 *
 * O cadastro (#5815) era caminho só de ida: nome, "quando enviar", agentes e o
 * estado `ativo` só mudavam por SQL. O que estes casos fixam:
 *
 *  (a) os agentes viram EXATAMENTE a lista enviada — entra quem falta, sai quem
 *      sobra, e o vínculo que continua não é tocado;
 *  (b) lista vazia desliga todos; lista AUSENTE não mexe em nenhum;
 *  (c) o material de outra empresa é 404 e nada é escrito — a rota usa service
 *      role, então o filtro de organização é a única cerca;
 *  (d) agente de outra empresa é recusado ANTES de qualquer escrita;
 *  (e) desativar e reativar mexem só em `ativo`;
 *  (f) quem não é `manager` não altera.
 *
 * O cliente administrativo é um banco de mentira que APLICA os filtros: um mock
 * que devolve sempre a mesma linha deixaria passar a falta do filtro de
 * organização, que é o defeito que (c) existe para pegar.
 */
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => null) }));

const { PATCH } = await import("@/app/api/v1/materiais/[id]/route");

const ORG = "0b110000-0000-4000-8000-000000000001";
const OUTRA_ORG = "0b110000-0000-4000-8000-000000000002";
const SOFIA = "0b110000-0000-4000-8000-0000000000a1";
const BRUNO = "0b110000-0000-4000-8000-0000000000a2";
const CARLA = "0b110000-0000-4000-8000-0000000000a3";
const AGENTE_DE_FORA = "0b110000-0000-4000-8000-0000000000b1";
const MATERIAL = "0b110000-0000-4000-8000-0000000000f1";
const MATERIAL_DE_FORA = "0b110000-0000-4000-8000-0000000000f2";

type Linha = Record<string, unknown>;

let banco: Record<string, Linha[]>;
/** Toda escrita que a rota pediu, na ordem. */
let escritas: { tabela: string; operacao: string; empresa: unknown }[];
/** `tabela:operacao` que o banco recusa, para os casos de falha. */
let quebra: string | null;

function consulta(tabela: string) {
  const filtros: ((l: Linha) => boolean)[] = [];
  let operacao = "select";
  let valores: Linha | Linha[] = {};
  let empresa: unknown;

  const executar = () => {
    if (quebra === `${tabela}:${operacao}`) return { data: null, error: { message: "quebrou" } };
    const linhas = banco[tabela] ?? [];
    const alvo = linhas.filter((l) => filtros.every((f) => f(l)));
    if (operacao !== "select") escritas.push({ tabela, operacao, empresa });
    if (operacao === "update") alvo.forEach((l) => Object.assign(l, valores));
    if (operacao === "delete") banco[tabela] = linhas.filter((l) => !alvo.includes(l));
    if (operacao === "upsert") linhas.push(...(valores as Linha[]));
    return { data: alvo.map((l) => ({ ...l })), error: null };
  };

  const no = {
    select: () => no,
    eq: (coluna: string, valor: unknown) => {
      if (coluna === "organization_id") empresa = valor;
      filtros.push((l) => l[coluna] === valor);
      return no;
    },
    in: (coluna: string, lista: unknown[]) => {
      filtros.push((l) => lista.includes(l[coluna]));
      return no;
    },
    update: (v: Linha) => {
      operacao = "update";
      valores = v;
      return no;
    },
    upsert: (v: Linha[]) => {
      operacao = "upsert";
      valores = v;
      empresa = v[0]?.organization_id;
      return no;
    },
    delete: () => {
      operacao = "delete";
      return no;
    },
    maybeSingle: async () => {
      const r = executar();
      return r.error ? r : { data: r.data?.[0] ?? null, error: null };
    },
    then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
      Promise.resolve().then(executar).then(ok, erro),
  };
  return no;
}

function pedir(corpo: unknown, id = MATERIAL): Promise<Response> {
  const req = new Request(`http://localhost/api/v1/materiais/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
  return PATCH(req as unknown as NextRequest, { params: Promise.resolve({ id }) });
}

const agentesDe = (material: string) =>
  (banco.crm_materiais_do_agente ?? [])
    .filter((v) => v.material_id === material)
    .map((v) => v.agent_id)
    .sort();

const linhaDe = (material: string) => banco.crm_materiais?.find((m) => m.id === material);

beforeEach(() => {
  vi.mocked(audit).mockClear();
  vi.mocked(requireRole).mockClear();
  escritas = [];
  quebra = null;
  banco = {
    ai_agents: [
      { id: SOFIA, organization_id: ORG },
      { id: BRUNO, organization_id: ORG },
      { id: CARLA, organization_id: ORG },
      { id: AGENTE_DE_FORA, organization_id: OUTRA_ORG },
    ],
    crm_materiais: [
      {
        id: MATERIAL,
        organization_id: ORG,
        nome: "Tabela 2025",
        quando_enviar: "Quando pedirem preço",
        ativo: true,
      },
      {
        id: MATERIAL_DE_FORA,
        organization_id: OUTRA_ORG,
        nome: "Segredo da outra",
        quando_enviar: "",
        ativo: true,
      },
    ],
    crm_materiais_do_agente: [
      { organization_id: ORG, material_id: MATERIAL, agent_id: SOFIA },
      { organization_id: ORG, material_id: MATERIAL, agent_id: BRUNO },
      { organization_id: OUTRA_ORG, material_id: MATERIAL_DE_FORA, agent_id: AGENTE_DE_FORA },
    ],
  };
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue({ from: consulta } as never);
});

describe("PATCH /api/v1/materiais/:id", () => {
  it("corrige nome e 'quando enviar' sem mexer nos agentes", async () => {
    const res = await pedir({ nome: "  Tabela 2026 ", quando_enviar: "Quando pedirem valores" });

    expect(res.status).toBe(200);
    expect(linhaDe(MATERIAL)).toMatchObject({
      nome: "Tabela 2026",
      quando_enviar: "Quando pedirem valores",
      ativo: true,
    });
    expect(agentesDe(MATERIAL)).toEqual([SOFIA, BRUNO]);
    const corpo = (await res.json()) as { data: { nome: string; agentes: string[] } };
    expect(corpo.data.nome).toBe("Tabela 2026");
    expect([...corpo.data.agentes].sort()).toEqual([SOFIA, BRUNO]);
  });

  it("troca os agentes pela lista enviada: entra quem falta, sai quem sobra (a)", async () => {
    const res = await pedir({ agentes: [BRUNO, CARLA] });

    expect(res.status).toBe(200);
    expect(agentesDe(MATERIAL)).toEqual([BRUNO, CARLA]);
    expect(banco.crm_materiais_do_agente).toContainEqual({
      organization_id: ORG,
      material_id: MATERIAL,
      agent_id: CARLA,
    });
    // O material da outra empresa segue com o agente dela.
    expect(agentesDe(MATERIAL_DE_FORA)).toEqual([AGENTE_DE_FORA]);
  });

  it("liga o agente novo ANTES de desligar o antigo: a falha no meio não deixa órfão", async () => {
    quebra = "crm_materiais_do_agente:upsert";
    const res = await pedir({ agentes: [CARLA] });

    expect(res.status).toBe(500);
    expect(agentesDe(MATERIAL)).toEqual([SOFIA, BRUNO]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("lista vazia desliga todos os agentes (b)", async () => {
    const res = await pedir({ agentes: [] });

    expect(res.status).toBe(200);
    expect(agentesDe(MATERIAL)).toEqual([]);
  });

  it("desativa e reativa mexendo só em `ativo` (e)", async () => {
    expect((await pedir({ ativo: false })).status).toBe(200);
    expect(linhaDe(MATERIAL)).toMatchObject({ nome: "Tabela 2025", ativo: false });
    expect(agentesDe(MATERIAL)).toEqual([SOFIA, BRUNO]);

    expect((await pedir({ ativo: true })).status).toBe(200);
    expect(linhaDe(MATERIAL)).toMatchObject({ ativo: true });
  });

  it("material de outra empresa é 404 e nada é escrito (c)", async () => {
    const res = await pedir({ nome: "Invadido", agentes: [] }, MATERIAL_DE_FORA);

    expect(res.status).toBe(404);
    expect(escritas).toEqual([]);
    expect(linhaDe(MATERIAL_DE_FORA)).toMatchObject({ nome: "Segredo da outra" });
    expect(agentesDe(MATERIAL_DE_FORA)).toEqual([AGENTE_DE_FORA]);
  });

  it("cada escrita leva a empresa, sem contar com a leitura que veio antes (c)", async () => {
    await pedir({ nome: "Tabela 2026", agentes: [BRUNO, CARLA] });

    expect(escritas).toEqual([
      { tabela: "crm_materiais_do_agente", operacao: "upsert", empresa: ORG },
      { tabela: "crm_materiais_do_agente", operacao: "delete", empresa: ORG },
      { tabela: "crm_materiais", operacao: "update", empresa: ORG },
    ]);
  });

  it("id que não é uuid é 404, e não 500 do banco", async () => {
    const res = await pedir({ nome: "X" }, "nao-e-uuid");
    expect(res.status).toBe(404);
    expect(escritas).toEqual([]);
  });

  it("agente de outra empresa é recusado antes de qualquer escrita (d)", async () => {
    const res = await pedir({ nome: "Tabela 2026", agentes: [SOFIA, AGENTE_DE_FORA] });

    expect(res.status).toBe(422);
    expect(escritas).toEqual([]);
    expect(linhaDe(MATERIAL)).toMatchObject({ nome: "Tabela 2025" });
  });

  it.each([
    ["nome vazio", { nome: "   " }],
    ["nome acima de 200", { nome: "x".repeat(201) }],
    ["'quando enviar' acima de 140", { quando_enviar: "x".repeat(141) }],
    ["agente que não é uuid", { agentes: ["sofia"] }],
    ["`ativo` que não é booleano", { ativo: "sim" }],
    ["corpo sem nada a mudar", {}],
    ["campo que a rota não altera", { storage_path: `${ORG}/outro.pdf` }],
    ["corpo que não é JSON", "{"],
  ])("recusa %s com 422, sem escrever", async (_caso, corpo) => {
    const res = await pedir(corpo);
    expect(res.status).toBe(422);
    expect(escritas).toEqual([]);
  });

  it("quem não é manager não altera (f)", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Só quem gerencia a empresa.", 403),
    } as never);

    const res = await pedir({ nome: "Tabela 2026" });

    expect(res.status).toBe(403);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
    expect(escritas).toEqual([]);
  });

  it("no acompanhamento só de leitura, a recusa volta antes de tudo", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      fail("forbidden", "Somente leitura.", 403) as never,
    );
    const res = await pedir({ ativo: false });
    expect(res.status).toBe(403);
    expect(requireRole).not.toHaveBeenCalled();
    expect(escritas).toEqual([]);
  });

  it("audita O QUE mudou, sem o texto que foi escrito", async () => {
    await pedir({ nome: "Tabela 2026", agentes: [BRUNO, CARLA] });

    expect(audit).toHaveBeenCalledTimes(1);
    const registro = vi.mocked(audit).mock.calls[0]?.[0];
    expect(registro).toMatchObject({
      action: "crm.material_updated",
      organizationId: ORG,
      resourceId: MATERIAL,
      metadata: { campos: ["nome", "agentes"], agentes_ligados: 1, agentes_desligados: 1 },
    });
    expect(JSON.stringify(registro)).not.toContain("Tabela 2026");
  });
});
