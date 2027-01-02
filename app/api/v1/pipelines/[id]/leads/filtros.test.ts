/**
 * A LISTA DO FUNIL RESPEITA OS FILTROS DA BARRA (#3172, fatia 2; #6412, item 3).
 *
 * ─── O defeito que este arquivo mede ────────────────────────────────────────
 *
 * Com a aba Lista aberta, a barra de filtros aparecia e não fazia nada: a rota
 * `…/leads` não recebia filtro nenhum. "Responsável: Vânia" e "Responsável:
 * Josi" mostravam os mesmos negócios.
 *
 * O caso ⭐ é o que distingue "filtrou na CONSULTA" de "filtrou a página depois
 * de lida": os negócios da Ana estão nas posições 4 e 5. Com `per_page=2`, a
 * página 1 sem filtro é [l1, l2]; filtrar essa página em memória daria [] —
 * e a Ana tem dois negócios. Só o filtro antes do `range` devolve [l4, l5].
 *
 * O dublê (`tests/helpers/stages-db-double`) aplica `eq`, `is`, `neq`, `order` e
 * `range` de verdade, então o que se mede é o handler, não um stub.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/kanban/empresa-no-card-ligada", () => ({
  empresaNoCardLigada: vi.fn(async () => false),
}));

import { empresaNoCardLigada } from "@/lib/kanban/empresa-no-card-ligada";
import { applyFilters } from "@/lib/kanban/filters";
import { recortaEncerradosAntigos } from "@/lib/kanban/recorte-de-encerrados";
import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import { SEM_CATEGORIA, categoriaDoMotivo } from "@/lib/leads/motivos-de-perda-do-funil";
import type { Lead } from "@/lib/types/leads";
import { ORG_ID, PIPE, authOk, funilRow, makeDb, type LeadRow } from "@/tests/helpers/stages-db-double";

const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BIA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGENTE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CONTATO_1 = "11111111-1111-4111-8111-111111111111";
const CONTATO_2 = "22222222-2222-4222-8222-222222222222";
const CONTATO_3 = "33333333-3333-4333-8333-333333333333";
const EMPRESA_1 = "55555555-5555-4555-8555-555555555555";

const SETTINGS = {
  fields: [
    { key: "codigo_interno", label: "Código interno", type: "text" },
    { key: "observacoes", label: "Observações", type: "textarea" },
    {
      key: "canal",
      label: "Canal da venda",
      type: "select",
      options: [
        { value: "loja_online", label: "Loja online" },
        { value: "venda_direta", label: "Venda direta" },
      ],
    },
    {
      key: "equipamentos",
      label: "Tipo de equipamento",
      type: "multiselect",
      options: [
        { value: "ar", label: "Ar condicionado" },
        { value: "paineis", label: "Painéis solares" },
      ],
    },
    { key: "n_fatura", label: "N.º fatura", type: "number" },
    { key: "nota_contato", label: "Nota", type: "text", escopo: "contato" },
  ],
  lost_reasons: [
    "É fornecedor",
    { label: "Possível fraude", categoria: "Risco" },
    { label: "Sem orçamento", categoria: "Cliente" },
  ],
};

const ctx = () => ({ params: Promise.resolve({ id: PIPE }) });
const requisicao = (qs: string) =>
  new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/leads${qs}`);

/**
 * Um negócio com as colunas de DONO explícitas. `null` e não ausente: o dublê
 * compara como o banco, e `undefined` não é `NULL`.
 */
function negocio(id: string, pos: number, over: Record<string, unknown> = {}): LeadRow {
  return {
    id,
    stage_id: "e1",
    pipeline_id: PIPE,
    organization_id: ORG_ID,
    contact_id: null,
    position_in_stage: pos,
    status: "open",
    title: id,
    description: null,
    owner_user_id: null,
    owner_agent_id: null,
    expected_close_date: null,
    lost_reason: null,
    tags: [],
    custom_fields: {},
    ...over,
  } as unknown as LeadRow;
}

/** Bia nas três primeiras posições, Ana nas duas últimas, mais um do agente e um sem dono. */
const FUNIL: LeadRow[] = [
  negocio("l1", 10, { owner_user_id: BIA }),
  negocio("l2", 20, { owner_user_id: BIA, status: "won" }),
  negocio("l3", 30, { owner_user_id: BIA, status: "lost" }),
  negocio("l4", 40, { owner_user_id: ANA }),
  negocio("l5", 50, { owner_user_id: ANA, status: "won" }),
  negocio("l6", 60, { owner_agent_id: AGENTE }),
  negocio("l7", 70),
];

async function ids(res: Response) {
  const corpo = (await res.json()) as { data: Array<{ id: string }>; meta?: { has_more: boolean } };
  return { ids: corpo.data.map((l) => l.id), hasMore: corpo.meta?.has_more };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(empresaNoCardLigada).mockResolvedValue(false);
});

describe("GET …/leads com os filtros da barra", () => {
  it("⭐ Responsável filtra ANTES do range: a página 1 da Ana são os negócios DELA", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const r = await ids(await GET(requisicao(`?page=1&per_page=2&owner=${ANA}`), ctx()));

    // Filtrar a página [l1, l2] depois de lida daria [] — o defeito da tela.
    expect(r.ids).toEqual(["l4", "l5"]);
    expect(r.hasMore).toBe(false);
  });

  it("trocar de pessoa troca a resposta (era o sintoma: Vânia e Josi viam o mesmo)", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const daAna = await ids(await GET(requisicao(`?owner=${ANA}`), ctx()));
    const daBia = await ids(await GET(requisicao(`?owner=${BIA}`), ctx()));

    expect(daAna.ids).toEqual(["l4", "l5"]);
    expect(daBia.ids).toEqual(["l1", "l2", "l3"]);
  });

  it("`agent:<uuid>` casa o dono AGENTE, e não uma pessoa com o mesmo id", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const r = await ids(await GET(requisicao(`?owner=agent:${AGENTE}`), ctx()));

    expect(r.ids).toEqual(["l6"]);
  });

  it("`unassigned` é sem dono NENHUM — negócio com agente tem dono, como no quadro", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const r = await ids(await GET(requisicao("?owner=unassigned"), ctx()));

    expect(r.ids).toEqual(["l7"]);
  });

  it("Status filtra, e combina com Responsável (E, não OU)", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const ganhos = await ids(await GET(requisicao("?status=won"), ctx()));
    const ganhosDaBia = await ids(await GET(requisicao(`?status=won&owner=${BIA}`), ctx()));

    expect(ganhos.ids).toEqual(["l2", "l5"]);
    expect(ganhosDaBia.ids).toEqual(["l2"]);
  });

  it("`any` e `all` são o \"Todos\" que a barra escreve: o funil inteiro, como sem filtro", async () => {
    authOk();
    makeDb({ leads: FUNIL });
    const { GET } = await import("./route");

    const todos = await ids(await GET(requisicao("?owner=any&status=all"), ctx()));

    expect(todos.ids).toEqual(["l1", "l2", "l3", "l4", "l5", "l6", "l7"]);
  });

  it("filtro que não se entende é 422 — e o banco de negócios nem é lido", async () => {
    authOk();
    const lidas: string[] = [];
    makeDb({
      leads: FUNIL,
      readError: (tabela) => {
        lidas.push(tabela);
        return null;
      },
    });
    const { GET } = await import("./route");

    const donoRuim = await GET(requisicao("?owner=vania"), ctx());
    const statusRuim = await GET(requisicao("?status=ganho"), ctx());
    const agenteRuim = await GET(requisicao("?owner=agent:xyz"), ctx());
    const modoRuim = await GET(requisicao("?modo=xor"), ctx());
    const atrasadoRuim = await GET(requisicao("?overdue=talvez"), ctx());
    const hojeRuim = await GET(requisicao("?overdue=1&hoje=invalida"), ctx());

    expect(donoRuim.status).toBe(422);
    expect(statusRuim.status).toBe(422);
    expect(agenteRuim.status).toBe(422);
    expect(modoRuim.status).toBe(422);
    expect(atrasadoRuim.status).toBe(422);
    expect(hojeRuim.status).toBe(422);
    // O funil inteiro com cara de filtrado é a resposta que não pode sair.
    expect(lidas).not.toContain("crm_leads");
  });

  it("o filtro não abre outra organização: `organization_id` continua na consulta", async () => {
    authOk();
    const vistos: Array<Array<[string, unknown]>> = [];
    makeDb({
      leads: FUNIL,
      readError: (tabela, filtros) => {
        if (tabela === "crm_leads") vistos.push(filtros);
        return null;
      },
    });
    const { GET } = await import("./route");

    await GET(requisicao(`?owner=${ANA}&status=open`), ctx());

    expect(vistos[0]).toContainEqual(["organization_id", ORG_ID]);
    expect(vistos[0]).toContainEqual(["owner_user_id", ANA]);
    expect(vistos[0]).toContainEqual(["status", "open"]);
  });

  it("busca sem acento casa título, descrição, campos do funil, contato, empresa e telefone por dígitos", async () => {
    authOk();
    vi.mocked(empresaNoCardLigada).mockResolvedValue(true);
    const leads: LeadRow[] = [
      negocio("por-titulo", 10, { title: "Instalação Andréia" }),
      negocio("por-texto", 20, { custom_fields: { codigo_interno: "TD-001" } }),
      negocio("por-select", 30, { custom_fields: { canal: "loja_online" } }),
      negocio("por-multi", 40, { custom_fields: { equipamentos: ["paineis"] } }),
      negocio("por-numero", 50, { custom_fields: { n_fatura: "888777" } }),
      negocio("por-contato", 60, { contact_id: CONTATO_1 }),
      negocio("por-anonimizado", 70, { contact_id: CONTATO_2 }),
      negocio("por-tel-campo", 80, { custom_fields: { codigo_interno: "(11) 91234-5678" } }),
    ];
    makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Vendas", settings: SETTINGS })],
      leads,
      contacts: [
        {
          id: CONTATO_1,
          organization_id: ORG_ID,
          name: "João Silva",
          display_name: "João Silva",
          phone_number: "+5511999998888",
          email: "joao@example.com",
          custom_fields: {},
          is_anonymized: false,
          company_id: EMPRESA_1,
          person_id: null,
          tags: [],
        },
        {
          id: CONTATO_2,
          organization_id: ORG_ID,
          name: "Segredo Apagado",
          display_name: "Segredo Apagado",
          phone_number: "+5511888887777",
          email: null,
          custom_fields: {},
          is_anonymized: true,
          company_id: EMPRESA_1,
          person_id: null,
          tags: [],
        },
      ],
      companies: [
        {
          id: EMPRESA_1,
          organization_id: ORG_ID,
          trade_name: "Clima Solar Ltda",
          legal_name: "Clima Solar",
        },
      ],
    });
    const { GET } = await import("./route");

    expect((await ids(await GET(requisicao("?q=andreia"), ctx()))).ids).toEqual(["por-titulo"]);
    expect((await ids(await GET(requisicao("?q=TD-001"), ctx()))).ids).toEqual(["por-texto"]);
    expect((await ids(await GET(requisicao("?q=Loja%20online"), ctx()))).ids).toEqual(["por-select"]);
    expect((await ids(await GET(requisicao("?q=loja_online"), ctx()))).ids).toEqual([]);
    expect((await ids(await GET(requisicao("?q=paineis%20solares"), ctx()))).ids).toEqual(["por-multi"]);
    expect((await ids(await GET(requisicao("?q=888777"), ctx()))).ids).toEqual([]);
    expect((await ids(await GET(requisicao("?q=joao"), ctx()))).ids).toEqual(["por-contato"]);
    expect((await ids(await GET(requisicao("?q=(11)%2099999-8888"), ctx()))).ids).toEqual(["por-contato"]);
    expect((await ids(await GET(requisicao("?q=clima%20solar"), ctx()))).ids).toEqual(["por-contato"]);
    expect((await ids(await GET(requisicao("?q=Segredo"), ctx()))).ids).toEqual([]);
    expect((await ids(await GET(requisicao("?q=912345678"), ctx()))).ids).toEqual(["por-tel-campo"]);
  });

  it("atravessa o corte de max_rows do PostgREST (>1000 negócios) com paginação e has_more corretos", async () => {
    authOk();
    const muitos: LeadRow[] = [
      negocio("n1", 10, { title: "Outro 1" }),
      negocio("n2", 20, { title: "Outro 2" }),
      negocio("n3", 30, { title: "Outro 3" }),
      negocio("n4", 40, { title: "Outro 4" }),
      negocio("n5", 50, { title: "Outro 5" }),
      negocio("n6", 60, { title: "Outro 6" }),
      negocio("m1", 70, { title: "Fatura FR M/17", custom_fields: { codigo_interno: "TD-001" } }),
      negocio("m2", 80, { title: "Outro 8", custom_fields: { codigo_interno: "TD-001" } }),
      negocio("m3", 90, { title: "Outro 9", custom_fields: { codigo_interno: "TD-001" } }),
    ];
    makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Vendas", settings: SETTINGS })],
      leads: muitos,
      maxRows: 3,
    });
    const { GET } = await import("./route");

    const p1 = await ids(await GET(requisicao("?page=1&per_page=2&q=TD-001"), ctx()));
    const p2 = await ids(await GET(requisicao("?page=2&per_page=2&q=TD-001"), ctx()));

    expect(p1).toEqual({ ids: ["m1", "m2"], hasMore: true });
    expect(p2).toEqual({ ids: ["m3"], hasMore: false });
  });

  it("filtra etiquetas nas três caixas (negócio, contato e conversa) em modo E e OU", async () => {
    authOk();
    const leads: LeadRow[] = [
      negocio("so-negocio", 10, { tags: ["vip", "solar"] }),
      negocio("so-contato", 20, { contact_id: CONTATO_1, tags: [] }),
      negocio("so-conversa", 30, { contact_id: CONTATO_2, tags: [] }),
      negocio("caixas-misturadas", 40, { contact_id: CONTATO_3, tags: ["vip"] }),
    ];
    makeDb({
      leads,
      contacts: [
        { id: CONTATO_1, organization_id: ORG_ID, tags: ["vip", "solar"] },
        { id: CONTATO_2, organization_id: ORG_ID, tags: [] },
        { id: CONTATO_3, organization_id: ORG_ID, tags: ["solar"] },
      ],
      conversations: [
        { id: "cv-1", organization_id: ORG_ID, contact_id: CONTATO_2, tags: ["vip"] },
        { id: "cv-2", organization_id: ORG_ID, contact_id: CONTATO_2, tags: ["solar"] },
      ],
    });
    const { GET } = await import("./route");

    const modoE = await ids(await GET(requisicao("?tag=vip&tag=solar"), ctx()));
    const modoOu = await ids(await GET(requisicao("?tag=vip&tag=solar&modo=ou"), ctx()));

    expect(modoE.ids).toEqual(["so-negocio", "so-contato", "so-conversa"]);
    expect(modoOu.ids).toEqual(["so-negocio", "so-contato", "so-conversa", "caixas-misturadas"]);
  });

  it("atrasados filtra abertos com data anterior ao hoje informado, antes da paginação", async () => {
    authOk();
    const leads: LeadRow[] = [
      negocio("futuro", 10, { status: "open", expected_close_date: "2026-06-20" }),
      negocio("hoje", 20, { status: "open", expected_close_date: "2026-06-15" }),
      negocio("ganho-antigo", 30, { status: "won", expected_close_date: "2026-06-01" }),
      negocio("sem-data", 40, { status: "open", expected_close_date: null }),
      negocio("atrasado-1", 50, { status: "open", expected_close_date: "2026-06-14" }),
      negocio("atrasado-2", 60, { status: "open", expected_close_date: "2026-05-01" }),
    ];
    makeDb({ leads });
    const { GET } = await import("./route");

    const p1 = await ids(await GET(requisicao("?page=1&per_page=1&overdue=1&hoje=2026-06-15"), ctx()));
    const p2 = await ids(await GET(requisicao("?page=2&per_page=1&overdue=1&hoje=2026-06-15"), ctx()));

    expect(p1).toEqual({ ids: ["atrasado-1"], hasMore: true });
    expect(p2).toEqual({ ids: ["atrasado-2"], hasMore: false });
  });

  it("motivo e categoria da perda (incluindo Sem categoria) batem com o Quadro", async () => {
    authOk();
    const leads: LeadRow[] = [
      negocio("aberto", 10, { status: "open", lost_reason: "Possível fraude" }),
      negocio("sem-motivo", 20, { status: "lost", lost_reason: null }),
      negocio("fornecedor", 30, { status: "lost", lost_reason: "É fornecedor" }),
      negocio("fraude", 40, { status: "lost", lost_reason: "Possível fraude" }),
      negocio("orcamento", 50, { status: "lost", lost_reason: "Sem orçamento" }),
    ];
    makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Vendas", settings: SETTINGS })],
      leads,
    });
    const { GET } = await import("./route");

    expect((await ids(await GET(requisicao("?motivo=Poss%C3%ADvel%20fraude"), ctx()))).ids).toEqual([
      "fraude",
    ]);
    expect((await ids(await GET(requisicao("?categoria=Risco"), ctx()))).ids).toEqual(["fraude"]);
    expect(
      (await ids(await GET(requisicao(`?categoria=${encodeURIComponent(SEM_CATEGORIA)}`), ctx())))
        .ids,
    ).toEqual(["fornecedor"]);
    expect((await ids(await GET(requisicao("?status=won&categoria=Risco"), ctx()))).ids).toEqual([]);
  });

  it("produz exatamente o mesmo resultado do Quadro (applyFilters) em filtros combinados", async () => {
    authOk();
    const baseLeads: LeadRow[] = [
      negocio("a", 10, {
        owner_user_id: ANA,
        status: "open",
        title: "Orçamento José",
        expected_close_date: "2026-06-10",
        tags: ["vip"],
        custom_fields: { canal: "loja_online" },
      }),
      negocio("b", 20, {
        owner_user_id: ANA,
        status: "open",
        title: "Outro",
        expected_close_date: "2026-06-10",
        tags: ["vip"],
        custom_fields: { canal: "venda_direta" },
      }),
      negocio("c", 30, {
        owner_user_id: ANA,
        status: "open",
        title: "Orçamento Maria",
        expected_close_date: "2026-06-20",
        tags: ["vip"],
        custom_fields: { canal: "loja_online" },
      }),
    ];
    makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Vendas", settings: SETTINGS })],
      leads: baseLeads,
    });
    const { GET } = await import("./route");

    const doQuadro = applyFilters(
      baseLeads as unknown as Lead[],
      {
        owner: ANA,
        search: "loja online",
        tag: ["vip"],
        overdueOnly: true,
      },
      {
        camposDoFunil: camposDoFunil(SETTINGS),
        categoriaDo: (m) => categoriaDoMotivo(m, SETTINGS),
        hoje: "2026-06-15",
      },
    ).map((l) => l.id);

    const daLista = await ids(
      await GET(
        requisicao(`?owner=${ANA}&q=loja%20online&tag=vip&overdue=1&hoje=2026-06-15`),
        ctx(),
      ),
    );

    expect(daLista.ids).toEqual(doQuadro);
    expect(daLista.ids).toEqual(["a"]);
  });

  it("busca e etiqueta mantêm `organization_id` nas leituras auxiliares de contatos e conversas", async () => {
    authOk();
    const vistos: Record<string, Array<Array<[string, unknown]>>> = {};
    makeDb({
      leads: [negocio("l1", 10, { contact_id: CONTATO_1, tags: [] })],
      contacts: [{ id: CONTATO_1, organization_id: ORG_ID, tags: ["vip"], name: "Ana" }],
      conversations: [{ id: "cv-1", organization_id: ORG_ID, contact_id: CONTATO_1, tags: ["vip"] }],
      readError: (tabela, filtros) => {
        (vistos[tabela] ??= []).push(filtros);
        return null;
      },
    });
    const { GET } = await import("./route");

    await GET(requisicao("?q=ana&tag=vip"), ctx());

    expect(vistos.crm_leads?.[0]).toContainEqual(["organization_id", ORG_ID]);
    expect(vistos.contacts?.[0]).toContainEqual(["organization_id", ORG_ID]);
    expect(vistos.conversations?.[0]).toContainEqual(["organization_id", ORG_ID]);
  });
});

const DIA = 24 * 60 * 60 * 1000;
const ha = (dias: number) => new Date(Date.now() - dias * DIA).toISOString();

describe("GET …/leads esconde negócio de contato pessoal, como o Quadro", () => {
  const funilComPessoal = () => {
    const leituras: Array<Array<[string, unknown]>> = [];
    makeDb({
      leads: [
        negocio("pessoal", 10, {
          contact_id: CONTATO_1,
          title: "Assunto particular",
          tags: ["vip"],
          contato_pessoal: true,
        }),
        negocio("comum-1", 20, { contact_id: CONTATO_2, title: "Assunto comum", tags: ["vip"] }),
        negocio("comum-2", 30, { title: "Assunto sem contato", tags: ["vip"] }),
      ],
      contacts: [
        {
          id: CONTATO_1,
          organization_id: ORG_ID,
          name: "Parente Particular",
          display_name: "Parente Particular",
          phone_number: "+5511966665555",
          is_anonymized: false,
          tags: [],
        },
        {
          id: CONTATO_2,
          organization_id: ORG_ID,
          name: "Cliente Comum",
          display_name: "Cliente Comum",
          phone_number: "+5511977774444",
          is_anonymized: false,
          tags: [],
        },
      ],
      readError: (tabela, filtros) => {
        if (tabela === "crm_leads") leituras.push(filtros);
        return null;
      },
    });
    return leituras;
  };

  it("⭐ sem busca: some antes da paginação, com uma leitura só de negócios", async () => {
    authOk();
    const leituras = funilComPessoal();
    const { GET } = await import("./route");

    const p1 = await ids(await GET(requisicao("?page=1&per_page=1"), ctx()));
    expect(leituras).toHaveLength(1);
    const p2 = await ids(await GET(requisicao("?page=2&per_page=1"), ctx()));

    expect(p1).toEqual({ ids: ["comum-1"], hasMore: true });
    expect(p2).toEqual({ ids: ["comum-2"], hasMore: false });
    expect((await ids(await GET(requisicao("?status=open"), ctx()))).ids).not.toContain("pessoal");
  });

  it("⭐ com busca ou etiqueta: não se acha por título, nome nem telefone do contato", async () => {
    authOk();
    funilComPessoal();
    const { GET } = await import("./route");

    for (const q of ["particular", "Parente", "96666-5555"]) {
      const r = await ids(await GET(requisicao(`?q=${encodeURIComponent(q)}`), ctx()));
      expect(r, q).toEqual({ ids: [], hasMore: false });
    }
    expect((await ids(await GET(requisicao("?q=Cliente"), ctx()))).ids).toEqual(["comum-1"]);
    expect(await ids(await GET(requisicao("?q=assunto&per_page=2"), ctx()))).toEqual({
      ids: ["comum-1", "comum-2"],
      hasMore: false,
    });
    expect((await ids(await GET(requisicao("?tag=vip"), ctx()))).ids).toEqual(["comum-1", "comum-2"]);
  });
});

describe("GET …/leads aplica o recorte de encerrados antigos do funil, como o Quadro", () => {
  const GANHO_90 = "90909090-9090-4090-8090-909090909090";
  const PERDIDO_40 = "40404040-4040-4040-8040-404040404040";
  const LINHAS: LeadRow[] = [
    negocio(GANHO_90, 10, { status: "won", closed_at: ha(90), title: "Obra antiga" }),
    negocio("aberto-400", 20, { closed_at: null, title: "Obra aberta" }),
    negocio(PERDIDO_40, 30, { status: "lost", closed_at: ha(40), title: "Obra perdida" }),
    negocio("ganho-2", 40, { status: "won", closed_at: ha(2), title: "Obra nova" }),
    negocio("sem-data", 50, { status: "lost", closed_at: null, title: "Obra sem data" }),
    negocio("reaberto", 60, { status: "open", closed_at: ha(200), title: "Obra reaberta" }),
  ];
  const TODOS = LINHAS.map((l) => l.id);
  const funilCom = (settings: Record<string, unknown>, leads = LINHAS) => {
    const leituras: Array<Array<[string, unknown]>> = [];
    makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Vendas", settings })],
      leads,
      readError: (tabela, filtros) => {
        if (tabela === "crm_leads") leituras.push(filtros);
        return null;
      },
    });
    return leituras;
  };
  const doQuadro = (dias: number, manter: string | null = null) =>
    recortaEncerradosAntigos(LINHAS as unknown as Lead[], dias, new Date(), manter).map((l) => l.id);

  it("⭐ sem busca: o mesmo conjunto do Quadro, cortado antes da página e em uma leitura só", async () => {
    authOk();
    const leituras = funilCom({ ocultar_encerrados_dias: 30 });
    const { GET } = await import("./route");

    const p1 = await ids(await GET(requisicao("?page=1&per_page=2"), ctx()));
    expect(leituras).toHaveLength(1);
    const p2 = await ids(await GET(requisicao("?page=2&per_page=2"), ctx()));

    expect(p1).toEqual({ ids: ["aberto-400", "ganho-2"], hasMore: true });
    expect(p2).toEqual({ ids: ["sem-data", "reaberto"], hasMore: false });
    expect([...p1.ids, ...p2.ids]).toEqual(doQuadro(30));
    expect((await ids(await GET(requisicao("?status=won"), ctx()))).ids).toEqual(["ganho-2"]);
  });

  it("⭐ com busca: o mesmo conjunto e o mesmo has_more", async () => {
    authOk();
    funilCom({ ocultar_encerrados_dias: 30 });
    const { GET } = await import("./route");

    const p1 = await ids(await GET(requisicao("?q=obra&page=1&per_page=2"), ctx()));
    const p2 = await ids(await GET(requisicao("?q=obra&page=2&per_page=2"), ctx()));

    expect(p1).toEqual({ ids: ["aberto-400", "ganho-2"], hasMore: true });
    expect(p2).toEqual({ ids: ["sem-data", "reaberto"], hasMore: false });
    expect((await ids(await GET(requisicao("?q=antiga"), ctx()))).ids).toEqual([]);
  });

  it("opção ausente, 0 ou fora da faixa não esconde nada", async () => {
    authOk();
    const { GET } = await import("./route");

    for (const settings of [{}, { ocultar_encerrados_dias: 0 }, { ocultar_encerrados_dias: 9999 }]) {
      funilCom(settings);
      expect((await ids(await GET(requisicao(""), ctx()))).ids).toEqual(TODOS);
    }
  });

  it("⭐ o negócio do `?lead=` fica, com e sem busca, e só ele", async () => {
    authOk();
    funilCom({ ocultar_encerrados_dias: 30 });
    const { GET } = await import("./route");

    const semBusca = await ids(await GET(requisicao(`?lead=${GANHO_90}`), ctx()));
    const comBusca = await ids(await GET(requisicao(`?lead=${GANHO_90}&q=obra`), ctx()));

    expect(semBusca.ids).toEqual(doQuadro(30, GANHO_90));
    expect(comBusca.ids).toEqual(doQuadro(30, GANHO_90));
    expect((await ids(await GET(requisicao(`?lead=${GANHO_90}&status=lost`), ctx()))).ids).toEqual([
      "sem-data",
    ]);
  });

  it("`?lead=` que não é id é ignorado, como no Quadro, e não entra na consulta", async () => {
    authOk();
    funilCom({ ocultar_encerrados_dias: 30 });
    const { GET } = await import("./route");

    for (const lead of ["abc", "x,status.neq.open", "x),or(status.neq.open"]) {
      const res = await GET(requisicao(`?lead=${encodeURIComponent(lead)}`), ctx());
      expect(res.status).toBe(200);
      expect((await ids(res)).ids).toEqual(doQuadro(30));
    }
  });

  it("⭐ `?lead=` não traz de volta negócio de contato pessoal", async () => {
    authOk();
    funilCom({ ocultar_encerrados_dias: 30 }, [
      negocio(GANHO_90, 10, {
        status: "won",
        closed_at: ha(90),
        title: "Obra",
        contato_pessoal: true,
      }),
    ]);
    const { GET } = await import("./route");

    expect((await ids(await GET(requisicao(`?lead=${GANHO_90}`), ctx()))).ids).toEqual([]);
    expect((await ids(await GET(requisicao(`?lead=${GANHO_90}&q=obra`), ctx()))).ids).toEqual([]);
  });
});
