import { beforeEach, describe, expect, it } from "vitest";

import {
  countAs,
  GOV_AGENT_A,
  GOV_CONTACT_1,
  GOV_ORG,
  GOV_VIEWER,
  lastLine,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * #6259 — a troca de itens da proposta é atômica.
 *
 * O PATCH manual e o apply do assistente chamam
 * `public.fn_proposta_substitui_itens`, que faz o UPDATE guardado pela revision
 * e o status, o DELETE dos itens antigos e o INSERT dos substitutos numa única
 * transação. Aqui provamos contra Postgres real que uma falha no INSERT (CHECK
 * do preço negativo) ou no DELETE (trigger transitório) desfaz tudo — revisão,
 * cabeçalho e itens originais ficam intactos — e que a mesma revision pode ser
 * reenviada para repetir a edição.
 */
const PROP = "cccccccc-9999-4000-8000-000000000901";

type Estado = {
  revision: number;
  total_cents: number;
  titulo: string;
  condicoes: string;
  pricing_status: string;
  itens: Array<{
    descricao: string;
    quantidade: number;
    preco_unitario_cents: number | null;
  }>;
};

const CAMPOS_EDICAO = JSON.stringify({ titulo: "Editada", condicoes: "à vista" });

const ITENS_VALIDOS = JSON.stringify([
  {
    product_id: null,
    descricao: "Item A",
    quantidade: 2,
    preco_unitario_cents: 1200,
    desconto_cents: 0,
    position: 1000,
  },
  {
    product_id: null,
    descricao: "Item B",
    quantidade: 1,
    preco_unitario_cents: 5000,
    desconto_cents: 0,
    position: 2000,
  },
]);

function chamar(revision: number, itens: string, totalCents = 7400): string {
  return sql(`
    select coalesce(
      public.fn_proposta_substitui_itens(
        '${GOV_ORG}'::uuid,
        '${PROP}'::uuid,
        ${revision}::bigint,
        '${CAMPOS_EDICAO}'::jsonb,
        ${totalCents}::bigint,
        'manual'::text,
        '${itens}'::jsonb
      )::text,
      'null'
    );
  `);
}

function estado(): Estado {
  return JSON.parse(
    sql(`
      select json_build_object(
        'revision', p.revision,
        'total_cents', p.total_cents,
        'titulo', p.titulo,
        'condicoes', p.condicoes,
        'pricing_status', p.pricing_status,
        'itens', coalesce((
          select json_agg(json_build_object(
            'descricao', i.descricao,
            'quantidade', i.quantidade,
            'preco_unitario_cents', i.preco_unitario_cents
          ) order by i.position)
          from public.crm_proposal_items i
          where i.organization_id = '${GOV_ORG}'
            and i.proposal_id = p.id
        ), '[]'::json)
      )::text
      from public.crm_proposals p
      where p.organization_id = '${GOV_ORG}'
        and p.id = '${PROP}';
    `),
  ) as Estado;
}

beforeEach(() => {
  seedGov();
  sql(`
    delete from public.crm_proposals where id = '${PROP}';
    insert into public.crm_proposals
      (id, organization_id, contact_id, titulo, condicoes, status, revision, total_cents, pricing_status, moeda)
    values
      ('${PROP}', '${GOV_ORG}', '${GOV_CONTACT_1}', 'Original', 'Entrada de 50%', 'rascunho', 1, 6200, 'manual', 'BRL');
    insert into public.crm_proposal_items
      (organization_id, proposal_id, descricao, quantidade, preco_unitario_cents, desconto_cents, position)
    values
      ('${GOV_ORG}', '${PROP}', 'Item A', 1, 1200, 0, 1000),
      ('${GOV_ORG}', '${PROP}', 'Item B', 1, 5000, 0, 2000);
  `);
});

describe("fn_proposta_substitui_itens — troca atômica dos itens da proposta", () => {
  const ESTADO_INICIAL: Estado = {
    revision: 1,
    total_cents: 6200,
    titulo: "Original",
    condicoes: "Entrada de 50%",
    pricing_status: "manual",
    itens: [
      { descricao: "Item A", quantidade: 1, preco_unitario_cents: 1200 },
      { descricao: "Item B", quantidade: 1, preco_unitario_cents: 5000 },
    ],
  };

  it("falha no INSERT do substituto desfaz UPDATE e DELETE, preserva tudo e permite repetir a edição na mesma revision", () => {
    const itensComPrecoNegativo = JSON.stringify([
      {
        product_id: null,
        descricao: "Item A",
        quantidade: 2,
        preco_unitario_cents: -1,
        desconto_cents: 0,
        position: 1000,
      },
    ]);

    expect(() => chamar(1, itensComPrecoNegativo)).toThrow(
      /crm_proposal_items_preco_nao_negativo|check constraint/i,
    );
    // A revision, o cabeçalho e os dois itens originais continuam intactos:
    // não há revisão nova órfã nem proposta sem itens.
    expect(estado()).toEqual(ESTADO_INICIAL);

    // A MESMA edição válida, na MESMA revision 1, agora funciona.
    expect(chamar(1, ITENS_VALIDOS)).toBe("2");
    expect(estado()).toEqual({
      revision: 2,
      total_cents: 7400,
      titulo: "Editada",
      condicoes: "à vista",
      pricing_status: "manual",
      itens: [
        { descricao: "Item A", quantidade: 2, preco_unitario_cents: 1200 },
        { descricao: "Item B", quantidade: 1, preco_unitario_cents: 5000 },
      ],
    });
  });

  it("falha no DELETE dos itens antigos também desfaz o UPDATE do cabeçalho", () => {
    sql(`
      create or replace function public.fn_teste_falha_no_delete_da_proposta()
      returns trigger
      language plpgsql
      as $$
      begin
        raise exception 'falha simulada no delete dos itens';
      end;
      $$;
      create trigger trg_teste_falha_no_delete_da_proposta
        before delete on public.crm_proposal_items
        for each row execute function public.fn_teste_falha_no_delete_da_proposta();
    `);

    try {
      expect(() => chamar(1, ITENS_VALIDOS)).toThrow(/falha simulada no delete dos itens/);
      expect(estado()).toEqual(ESTADO_INICIAL);
    } finally {
      sql(`
        drop trigger if exists trg_teste_falha_no_delete_da_proposta on public.crm_proposal_items;
        drop function if exists public.fn_teste_falha_no_delete_da_proposta();
      `);
    }

    // O retry na mesma revision passa depois que o DELETE volta a funcionar.
    expect(chamar(1, ITENS_VALIDOS)).toBe("2");
    expect(estado().revision).toBe(2);
  });

  it("revision concorrente (já avançada) não altera nada e devolve NULL", () => {
    expect(chamar(1, ITENS_VALIDOS)).toBe("2");
    const depoisDoSucesso = estado();

    expect(chamar(1, JSON.stringify([]), 0)).toBe("null");
    expect(estado()).toEqual(depoisDoSucesso);
  });
});

/**
 * A função é `security invoker`: chamada por uma sessão comum, quem decide o
 * que ela alcança são as policies de `crm_proposals` e `crm_proposal_items`.
 * Os casos acima rodam como dono do banco, onde a RLS não vale; estes chamam
 * como `authenticated` com o JWT de cada pessoa — o caminho da sessão de tela.
 *
 * O último caso é o caminho SEM RLS (cliente de serviço, usado quando a rota
 * é chamada por token): ali a única guarda é o filtro de organização de
 * dentro da função.
 */
const ORG_VIZINHA = "cccccccc-9999-4000-8000-000000000902";
const ADMIN_VIZINHO = "cccccccc-9999-4000-8000-000000000903";

function chamarComo(userId: string, org: string, revision: number): string {
  return lastLine(
    sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
      select coalesce(
        public.fn_proposta_substitui_itens(
          '${org}'::uuid,
          '${PROP}'::uuid,
          ${revision}::bigint,
          '${CAMPOS_EDICAO}'::jsonb,
          7400::bigint,
          'manual'::text,
          '${ITENS_VALIDOS}'::jsonb
        )::text,
        'null'
      );
    `),
  );
}

describe("fn_proposta_substitui_itens — chamada por uma sessão comum, sob RLS", () => {
  beforeEach(() => {
    sql(`
      insert into auth.users (id, email)
        values ('${ADMIN_VIZINHO}', 'gov-vizinho-6259@invariant.test') on conflict do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG_VIZINHA}', 'gov-inv-6259', 'Gov 6259', 'Gov 6259')
        on conflict do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${ADMIN_VIZINHO}', '${ORG_VIZINHA}', 'admin', now()) on conflict do nothing;
    `);
  });

  it("agente da organização troca os itens da própria proposta", () => {
    expect(chamarComo(GOV_AGENT_A, GOV_ORG, 1)).toBe("2");
    expect(estado()).toMatchObject({
      revision: 2,
      total_cents: 7400,
      titulo: "Editada",
      itens: [
        { descricao: "Item A", quantidade: 2, preco_unitario_cents: 1200 },
        { descricao: "Item B", quantidade: 1, preco_unitario_cents: 5000 },
      ],
    });
  });

  it("viewer da organização não troca: NULL e nada muda", () => {
    const antes = estado();
    expect(chamarComo(GOV_VIEWER, GOV_ORG, 1)).toBe("null");
    expect(estado()).toEqual(antes);
  });

  it("admin de OUTRA organização não troca (nem dizendo a organização dona) nem lê", () => {
    const antes = estado();
    // Passando a organização DONA da proposta: quem barra é a RLS da sessão.
    expect(chamarComo(ADMIN_VIZINHO, GOV_ORG, 1)).toBe("null");
    // Passando a própria: quem barra é o filtro de organização da função.
    expect(chamarComo(ADMIN_VIZINHO, ORG_VIZINHA, 1)).toBe("null");
    expect(estado()).toEqual(antes);

    const lerProposta = `select count(*) from public.crm_proposals where id = '${PROP}';`;
    const lerItens = `select count(*) from public.crm_proposal_items where proposal_id = '${PROP}';`;
    expect(countAs(ADMIN_VIZINHO, lerProposta)).toBe(0);
    expect(countAs(ADMIN_VIZINHO, lerItens)).toBe(0);
    // Controle positivo: a mesma leitura, por quem é da organização, enxerga.
    expect(countAs(GOV_AGENT_A, lerProposta)).toBe(1);
    expect(countAs(GOV_AGENT_A, lerItens)).toBe(2);
  });

  it("sem RLS (cliente de serviço): organização que não é a dona da proposta devolve NULL e nada muda", () => {
    const antes = estado();
    const out = sql(`
      select coalesce(
        public.fn_proposta_substitui_itens(
          '${ORG_VIZINHA}'::uuid,
          '${PROP}'::uuid,
          1::bigint,
          '${CAMPOS_EDICAO}'::jsonb,
          7400::bigint,
          'manual'::text,
          '${ITENS_VALIDOS}'::jsonb
        )::text,
        'null'
      );
    `);
    expect(lastLine(out)).toBe("null");
    expect(estado()).toEqual(antes);
  });
});
