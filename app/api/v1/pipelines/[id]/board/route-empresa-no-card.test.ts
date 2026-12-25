/**
 * GET /board — o card diz QUEM é o cliente: o nome do contato (toda instalação) e, com o módulo Empresas e
 * pessoas ligado, a empresa dele.
 *
 * Mede a ROTA com o dublê de banco: o que chega no payload, o que NÃO vaza de outra organização e o CUSTO
 * (leituras por quadro, nunca por card). O portão do módulo é dublado (`empresa-no-card-ligada`): ele
 * pergunta à instalação por um cliente admin, que aqui não existe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: "u-1", email: "t@t.com", orgId: "00000000-0000-4000-8000-000000000001" })),
}));
const ligado = vi.fn(async () => true);
vi.mock("@/lib/kanban/empresa-no-card-ligada", () => ({ empresaNoCardLigada: () => ligado() }));

import { createClient } from "@/lib/supabase/server";
import { ORG_ID, PIPE, funilRow, makeDb, negocio } from "@/tests/helpers/stages-db-double";

const ETAPA = "e2";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const AGORA = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();

const contato = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  organization_id: ORG_ID,
  is_personal: false,
  is_anonymized: false,
  phone_number: null,
  email: null,
  custom_fields: {},
  tags: [],
  name: null,
  display_name: null,
  person_id: null,
  company_id: null,
  ...extra,
});

const lead = (id: string, contact_id: string | null, title = "CA2316 visita") =>
  negocio(id, ETAPA, {
    contact_id,
    title,
    status: "open",
    owner_kind: "user",
    owner_user_id: null,
    owner_agent_id: null,
    stage_changed_at: AGORA,
    created_at: AGORA,
    position_in_stage: 1000,
  });

function montar(opts: Parameters<typeof makeDb>[0]) {
  const db = makeDb({ pipelines: [funilRow({ id: PIPE, name: "Pedidos", settings: {} })], stages: [], ...opts });
  vi.mocked(createClient).mockResolvedValue(db.client as never);
  return db;
}

async function lerQuadro() {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/board`), {
    params: Promise.resolve({ id: PIPE }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data?: { leads: Array<Record<string, unknown>> } };
  return body.data?.leads ?? [];
}

const EMPRESA = { id: "e-acme", organization_id: ORG_ID, trade_name: "ACME", legal_name: "ACME Ltda" };

beforeEach(() => {
  ligado.mockReset();
  ligado.mockResolvedValue(true);
});

describe("GET /board — o nome do contato (toda instalação)", () => {
  it("⭐ o nome do contato chega no card com o módulo B2B DESLIGADO", async () => {
    ligado.mockResolvedValue(false);
    montar({ leads: [lead("l1", "c1")], contacts: [contato("c1", { name: "Ana Souza" })] });
    const [l] = await lerQuadro();
    expect(l!.contact_label).toBe("Ana Souza");
    expect(l!.contact_company_name).toBeUndefined();
  });

  it("B2B desligado: nenhuma leitura de empresa, e `contacts` fica só na leitura do nome", async () => {
    ligado.mockResolvedValue(false);
    const db = montar({
      leads: [lead("l1", "c1")],
      contacts: [contato("c1", { name: "Ana", person_id: "p1" })],
      companies: [EMPRESA],
      companyPeople: [{ id: "v1", organization_id: ORG_ID, person_id: "p1", company_id: "e-acme", is_primary: true, created_at: AGORA }],
    });
    await lerQuadro();
    expect(db.leituras).not.toContain("company_people");
    expect(db.leituras).not.toContain("companies");
    // #6473: a leitura extra de ids de contatos pessoais foi removida — o corte
    // virou o campo calculado `contato_pessoal` na própria query de negócios.
    // Resta só a leitura de `contacts` que resolve o nome do card.
    expect(db.leituras.filter((t) => t === "contacts")).toHaveLength(1);
  });
});

describe("GET /board — a empresa do contato (módulo B2B ligado)", () => {
  it("⭐ a empresa chega pela ligação direta (`contacts.company_id`)", async () => {
    montar({ leads: [lead("l1", "c1")], contacts: [contato("c1", { name: "Ana", company_id: "e-acme" })], companies: [EMPRESA] });
    const [l] = await lerQuadro();
    expect(l!.contact_company_name).toBe("ACME");
  });

  it("a empresa chega pela pessoa (`company_people`), e a sessão não consulta a marca dela", async () => {
    const db = montar({
      leads: [lead("l1", "c1")],
      contacts: [contato("c1", { person_id: "p1" })],
      companies: [EMPRESA],
      companyPeople: [{ id: "v1", organization_id: ORG_ID, person_id: "p1", company_id: "e-acme", is_primary: true, created_at: AGORA }],
    });
    const [l] = await lerQuadro();
    expect(l!.contact_company_name).toBe("ACME");
    expect(db.leituras).not.toContain("people");
  });

  it("⭐ a empresa e o vínculo de OUTRA organização não vazam", async () => {
    montar({
      leads: [lead("l1", "c1")],
      contacts: [contato("c1", { person_id: "p1", company_id: "e-fora" })],
      companies: [{ ...EMPRESA, id: "e-fora", organization_id: OUTRA_ORG, trade_name: "SEGREDO DE FORA" }],
      companyPeople: [
        { id: "v1", organization_id: OUTRA_ORG, person_id: "p1", company_id: "e-fora", is_primary: true, created_at: AGORA },
      ],
    });
    const [l] = await lerQuadro();
    expect(l!.contact_company_name).toBeUndefined();
    expect(JSON.stringify(l)).not.toContain("SEGREDO DE FORA");
  });

  it("⭐ 2 e 12 negócios fazem o MESMO número de leituras (nunca por card)", async () => {
    const quadro = (n: number) => {
      const contatos = Array.from({ length: n }, (_, i) => contato(`c${i}`, { company_id: "e-acme" }));
      const leads = Array.from({ length: n }, (_, i) => lead(`l${i}`, `c${i}`));
      return montar({ leads, contacts: contatos, companies: [EMPRESA] });
    };
    const pequeno = quadro(2);
    await lerQuadro();
    const doisLeituras = pequeno.leituras.length;
    const grande = quadro(12);
    await lerQuadro();
    expect(grande.leituras.length).toBe(doisLeituras);
  });

  it("falha na leitura de `companies`: o quadro abre (200) e o card fica sem a empresa", async () => {
    montar({
      leads: [lead("l1", "c1")],
      contacts: [contato("c1", { name: "Ana", company_id: "e-acme" })],
      companies: [EMPRESA],
      readError: (tabela) => (tabela === "companies" ? { code: "XX000", message: "boom" } : null),
    });
    const [l] = await lerQuadro();
    expect(l!.contact_label).toBe("Ana");
    expect(l!.contact_company_name).toBeUndefined();
  });

  it("contato anonimizado não mostra nome nem empresa", async () => {
    montar({
      leads: [lead("l1", "c1")],
      contacts: [contato("c1", { name: "Ana", company_id: "e-acme", is_anonymized: true })],
      companies: [EMPRESA],
    });
    const [l] = await lerQuadro();
    expect(l!.contact_label).toBeUndefined();
    expect(l!.contact_company_name).toBeUndefined();
  });
});
