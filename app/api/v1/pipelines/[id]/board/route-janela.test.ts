/**
 * O QUADRO POR JANELA (#4321, passo 2).
 *
 * ─── O que muda, e o que NÃO muda ────────────────────────────────────────────
 *
 * O passo 1 (#5628) fez a leitura não cortar calada: `organization_id` no
 * filtro, colunas explícitas, leitura por páginas com `.range()` e o aviso
 * `truncado` quando o fim não podia ser provado. O que sobrou é o custo: o
 * quadro continua lendo o funil INTEIRO — o próprio comentário da rota registra
 * que "o quadro não pagina" —, e num funil grande cada abertura paga todas as
 * linhas, cada uma passando por `fn_can_view_lead`.
 *
 * Este arquivo mede a JANELA: quem manda `?limite=` recebe um pedaço, com um
 * cursor estável na ordem declarada do quadro (`position_in_stage, id`), e
 * pagina com ele. Quem NÃO manda continua recebendo exatamente o que recebia —
 * é o contrato que a tela usa hoje, e o caso (c) o tranca portão a portão.
 *
 * As réguas:
 *
 *  (a) a janela devolve SÓ o pedaço pedido, na ordem do quadro, e diz que há
 *      mais (`meta.has_more` + `meta.cursor`);
 *  (b) três páginas seguidas com o cursor não perdem nem repetem card — com
 *      posições EMPATADAS de propósito, porque o desempate por `id` é o que
 *      torna a página seguinte determinística;
 *  (c) sem parâmetros, o corpo é o de hoje (as três chaves de sempre, nenhum
 *      `meta` no envelope, nenhum aviso);
 *  (d) mover um card entre estágios continua correto: a posição que o movimento
 *      grava é a que a janela lê, e o card aparece UMA vez, na etapa nova;
 *  (e) negócio de OUTRA organização não aparece em página nenhuma.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    idioma: "pt-BR",
  })),
}));

import {
  ORG_ID,
  OUTRA_ORG,
  PIPE,
  etapa,
  funilRow,
  makeDb,
  negocio,
  type DbOpts,
  type LeadRow,
  type Registro,
} from "@/tests/helpers/stages-db-double";

/**
 * Um card com TODAS as colunas do contrato `Lead`.
 *
 * Completo porque o caso (c) compara o corpo inteiro: uma coluna que sumisse do
 * payload apareceria aqui como campo faltando.
 */
function card(id: string, stage: string, posicao: number, over: Partial<LeadRow> = {}) {
  return {
    ...negocio(id, stage),
    title: `Negócio ${id}`,
    description: null,
    lost_reason: null,
    nao_comercial_em: null,
    nao_comercial_motivo: null,
    nao_comercial_por: null,
    status: "open",
    position_in_stage: posicao,
    value_cents: 1000,
    recurring_value_cents: null,
    recurring_period: null,
    recurring_months: null,
    billing_to: null,
    billing_company_name: null,
    billing_tax_id: null,
    billing_address: null,
    billing_address_same_as_delivery: true,
    currency: "BRL",
    owner_user_id: null,
    owner_kind: null,
    owner_agent_id: null,
    assigned_at: null,
    last_activity_at: "2026-01-01T00:00:00.000Z",
    stage_changed_at: "2026-01-01T00:00:00.000Z",
    expected_close_date: null,
    closed_at: null,
    source: "manual",
    source_metadata: {},
    external_id: null,
    custom_fields: {},
    tags: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    created_by_user_id: null,
    ...over,
  } as LeadRow;
}

/**
 * O funil do teste: DUAS etapas e oito cards, com posições EMPATADAS.
 *
 * A ordem que o quadro declara é `(position_in_stage, id)`. Repetir posição é o
 * que faz o caso (b) medir o desempate: com a ordem só pela posição, dois cards
 * empatados poderiam trocar de página entre leituras e um deles sumiria.
 */
const CARDS = [
  card("a", "e1", 1000),
  card("b", "e1", 2000),
  card("c", "e1", 2000),
  card("d", "e1", 3000),
  card("e", "e2", 1000),
  card("f", "e2", 2000),
  card("g", "e2", 3000),
  card("h", "e2", 4000),
];

/** A ordem esperada — escrita à mão, e não derivada do código que se quer medir. */
const ORDEM_ESPERADA = ["a", "e", "b", "c", "f", "d", "g", "h"];

function banco({ leads, ...opts }: DbOpts = {}): Registro {
  return makeDb({
    // Cópia de cada linha: o dublê guarda os MESMOS objetos, e um caso que move
    // card (d, f) mudaria `CARDS` para os casos seguintes.
    ...(leads ? { leads: leads.map((l) => ({ ...l })) } : {}),
    pipelines: [
      funilRow({ id: PIPE, name: "Pedidos", settings: { fields: [], lost_reasons: [] } }),
    ],
    stages: [
      etapa({ id: "e1", name: "Novo", position: 1000 }),
      etapa({ id: "e2", name: "Negociação", position: 2000 }),
    ],
    ...opts,
  });
}

type Corpo = {
  data?: {
    pipeline?: { id: string };
    stages?: unknown[];
    leads?: Array<Record<string, unknown>>;
    truncado?: true;
  };
  meta?: { cursor?: string | null; has_more?: boolean };
  error?: { code?: string };
};

async function lerQuadro(qs = ""): Promise<{ status: number; corpo: Corpo; headers: Headers }> {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/${PIPE}/board${qs}`), {
    params: Promise.resolve({ id: PIPE }),
  });
  return { status: res.status, corpo: (await res.json()) as Corpo, headers: res.headers };
}

const idsDe = (corpo: Corpo) => (corpo.data?.leads ?? []).map((l) => l.id as string);

describe("GET /board — a janela do quadro (#4321, passo 2)", () => {
  it("⭐ (a) `?limite=3` devolve SÓ o pedaço, na ordem do quadro, e diz que há mais", async () => {
    banco({ leads: CARDS });

    const { status, corpo, headers } = await lerQuadro("?limite=3");
    expect(status).toBe(200);

    // O pedaço é o PREFIXO da ordem do quadro — não um pedaço qualquer.
    expect(idsDe(corpo)).toEqual(ORDEM_ESPERADA.slice(0, 3));
    expect(corpo.meta?.has_more).toBe(true);
    expect(typeof corpo.meta?.cursor).toBe("string");

    // Janela é leitura COMPLETA do que veio: nada de `truncado` (aquele aviso é
    // do fim que não deu para provar, e aqui o fim do pedaço é exato).
    expect(corpo.data?.truncado).toBeUndefined();
    expect(headers.get("X-Quadro-Truncado")).toBeNull();
  });

  it("⭐ (b) três páginas com o cursor não perdem nem repetem card", async () => {
    banco({ leads: CARDS });

    const vistos: string[] = [];
    let qs = "?limite=3";
    const paginas: string[][] = [];
    for (let i = 0; i < 3; i++) {
      const { status, corpo } = await lerQuadro(qs);
      expect(status).toBe(200);
      const ids = idsDe(corpo);
      paginas.push(ids);
      vistos.push(...ids);

      const cursor = corpo.meta?.cursor;
      if (!corpo.meta?.has_more) break;
      expect(typeof cursor).toBe("string");
      qs = `?limite=3&cursor=${encodeURIComponent(String(cursor))}`;
    }

    // Nenhum card perdido, nenhum repetido, e a concatenação é a ordem inteira.
    expect(vistos).toEqual(ORDEM_ESPERADA);
    expect(new Set(vistos).size).toBe(vistos.length);
    // Três páginas, como o caso promete.
    expect(paginas).toHaveLength(3);
    // O `id` desempata posição repetida: `b` e `c` (ambos em 2000) saem nesta
    // ordem, e não trocados entre a página 1 e a 2.
    expect(paginas[0]).toEqual(["a", "e", "b"]);
    expect(paginas[1]).toEqual(["c", "f", "d"]);
  });

  it("⭐ (c) sem parâmetros o quadro responde EXATAMENTE o de hoje", async () => {
    banco({ leads: CARDS });

    const { status, corpo } = await lerQuadro();
    expect(status).toBe(200);

    // O contrato de cima não muda: as três chaves de sempre, e mais nada.
    expect(Object.keys(corpo.data ?? {})).toEqual(["pipeline", "stages", "leads"]);
    // E o envelope também não ganha `meta`: quem não pediu janela não recebe
    // metadado de paginação nenhum.
    expect("meta" in corpo).toBe(false);
    expect(idsDe(corpo)).toEqual(ORDEM_ESPERADA);
  });

  it("⭐ (d) mover o card entre estágios continua correto na janela", async () => {
    const registro = banco({ leads: CARDS });

    // O movimento (`moveLeadHandler`) grava `stage_id` + `position_in_stage` na
    // linha; aqui a gravação é feita na tabela do dublê, que é o mesmo efeito.
    const linha = (registro.tabelas.crm_leads as unknown as LeadRow[]).find((l) => l.id === "d")!;
    linha.stage_id = "e2";
    linha.position_in_stage = 500;
    linha.stage_changed_at = "2026-02-01T00:00:00.000Z";

    const primeira = await lerQuadro("?limite=3");
    expect(idsDe(primeira.corpo)).toEqual(["d", "a", "e"]);

    // A paginação inteira depois do movimento: oito cards, `d` UMA vez só, e na
    // etapa nova.
    const vistos: string[] = [];
    let qs = "?limite=3";
    for (let i = 0; i < 3; i++) {
      const { corpo } = await lerQuadro(qs);
      vistos.push(...idsDe(corpo));
      if (!corpo.meta?.has_more) break;
      qs = `?limite=3&cursor=${encodeURIComponent(String(corpo.meta.cursor))}`;
    }
    expect(vistos).toEqual(["d", "a", "e", "b", "c", "f", "g", "h"]);
    expect(vistos.filter((id) => id === "d")).toHaveLength(1);

    const movido = (primeira.corpo.data?.leads ?? []).find((l) => l.id === "d");
    expect(movido?.stage_id).toBe("e2");
    expect(movido?.position_in_stage).toBe(500);
  });

  it("(f) card arrastado ENTRE duas páginas pode repetir ou faltar: o consumidor reconcilia por `id`", async () => {
    // Keyset sobre chave MUTÁVEL: a janela não promete foto consistente do funil
    // entre páginas. Este caso tranca o limite declarado em
    // `lib/kanban/paginacao-do-quadro.ts`, para que ninguém volte a escrever que
    // "o que já foi lido não volta".
    const registro = banco({ leads: CARDS });
    const linhas = registro.tabelas.crm_leads as unknown as LeadRow[];

    const primeira = await lerQuadro("?limite=3");
    expect(idsDe(primeira.corpo)).toEqual(["a", "e", "b"]);

    // Depois da página 1: `a` (já lido) vai para o fundo de e2; `g` (ainda não
    // lido) vai para o topo de e1, antes do cursor.
    const a = linhas.find((l) => l.id === "a")!;
    a.stage_id = "e2";
    a.position_in_stage = 5000;
    const g = linhas.find((l) => l.id === "g")!;
    g.stage_id = "e1";
    g.position_in_stage = 500;

    const vistos = idsDe(primeira.corpo);
    let qs = `?limite=3&cursor=${encodeURIComponent(String(primeira.corpo.meta?.cursor))}`;
    for (let i = 0; i < 5; i++) {
      const { corpo } = await lerQuadro(qs);
      vistos.push(...idsDe(corpo));
      if (!corpo.meta?.has_more) break;
      qs = `?limite=3&cursor=${encodeURIComponent(String(corpo.meta.cursor))}`;
    }

    expect(vistos).toEqual(["a", "e", "b", "c", "f", "d", "h", "a"]);
    expect(vistos.filter((id) => id === "a")).toHaveLength(2);
    expect(vistos).not.toContain("g");
  });

  it("⭐ (e) negócio de OUTRA organização não aparece em página nenhuma", async () => {
    banco({
      leads: [
        card("da-casa-1", "e1", 1000),
        card("de-fora", "e1", 500, { organization_id: OUTRA_ORG }),
        card("da-casa-2", "e1", 2000),
      ],
    });

    const { status, corpo } = await lerQuadro("?limite=2");
    expect(status).toBe(200);
    expect(idsDe(corpo)).toEqual(["da-casa-1", "da-casa-2"]);
    expect(idsDe(corpo)).not.toContain("de-fora");
    // Só dois cards visíveis: não há página seguinte.
    expect(corpo.meta?.has_more).toBe(false);
    expect(corpo.meta?.cursor).toBeNull();
  });

  it("recusa cursor inválido e limite fora da faixa em vez de ler o funil inteiro", async () => {
    banco({ leads: CARDS });

    const cursorRuim = await lerQuadro("?limite=3&cursor=nao-e-cursor");
    expect(cursorRuim.status).toBe(400);
    expect(cursorRuim.corpo.error?.code).toBe("invalid_cursor");

    const limiteRuim = await lerQuadro("?limite=0");
    expect(limiteRuim.status).toBe(422);
    expect(limiteRuim.corpo.error?.code).toBe("validation_failed");
  });

  it("a organização do quadro é a mesma da sessão: o dublê é da casa", async () => {
    // Guarda contra o teste (e) passar por acidente (dublê vazio).
    const registro = banco({ leads: CARDS });
    expect(registro.tabelas.crm_leads).toHaveLength(8);
    expect((registro.tabelas.crm_leads as unknown as LeadRow[])[0]!.organization_id).toBe(ORG_ID);
  });
});
