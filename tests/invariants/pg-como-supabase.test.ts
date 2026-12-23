import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * O INSTRUMENTO, medido antes de medir.
 *
 * `tests/pg-como-supabase.ts` é o que permite exercitar código que fala
 * `supabase.from(...)` contra o Postgres real do `test:db`. Um adaptador que
 * ignorasse um `.eq()` faria os testes que dependem dele passarem **pelo motivo
 * errado** — e nada vermelharia.
 *
 * Cada caso aqui é a sabotagem de uma peça do adaptador: filtro que não filtra,
 * ordem que não ordena, `maybeSingle` que engole duplicata, erro de constraint
 * que vira exceção em vez de `{error}`. Se um deles for removido, o teste que o
 * usa perde a garantia sem avisar.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});
const db = pgComoSupabase(pool);

const ORG = "ada57e00-0000-4000-8000-000000000001";
const ORG_OR = "ada57e00-0000-4000-8000-000000000318";

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'org-adaptador', 'Adaptador LTDA', 'Adaptador'),
            ($2, 'org-adaptador-or', 'Adaptador Or LTDA', 'Adaptador Or')
     on conflict (id) do nothing`,
    [ORG, ORG_OR],
  );
  // O trigger fn_seed_default_pipeline_for_org já criou "Pedidos". Estes são
  // funis EXTRA, com `position` fora de ordem alfabética de propósito.
  await pool.query(
    `insert into crm_pipelines (organization_id, name, slug, is_default, position) values
       ($1, 'Zulu',  'zulu',  false, 10),
       ($1, 'Alfa',  'alfa',  false, 30),
       ($1, 'Bravo', 'bravo', false, 20)
     on conflict do nothing`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.query("delete from organizations where id = any($1::uuid[])", [[ORG, ORG_OR]]);
  await pool.end();
});

describe("o adaptador FILTRA", () => {
  it("`.eq` restringe de verdade — sem isto, todo teste que o usa mede a tabela inteira", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("slug", "bravo")
      .maybeSingle();

    expect(error).toBeNull();
    // Se `.eq("slug",...)` fosse ignorado, viriam 4 linhas e `maybeSingle`
    // devolveria erro — a asserção abaixo morre nos dois casos.
    expect((data as { name: string } | null)?.name).toBe("Bravo");
  });

  it("filtro que não casa devolve `data: null` SEM erro — 'não achei' ≠ 'falhou'", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("slug", "nao-existe-este")
      .maybeSingle();

    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});

describe("o adaptador COMPARA — `lt`/`gt`, não só igualdade", () => {
  // Nasceram por pressão do mesmo mecanismo que trouxe `update` e `rpc`: o
  // `naoImplementado` estourou quando `vencePropostasDeDado` chamou `.lt`. Se
  // tivesse devolvido vazio, os 7 casos de vencimento ficariam VERDES medindo
  // nada — "nenhuma proposta vencida" é o resultado natural de uma lista vazia.
  it("`lt` filtra por menor que, e não devolve a tabela inteira", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name,position")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .lt("position", 25)
      .order("position", { ascending: true });
    const nomes = (data as Array<{ name: string }>).map((x) => x.name).sort();
    // position 10 e 20 entram; 30 fica de fora.
    expect(nomes).toEqual(["Bravo", "Zulu"]);
  });

  it("`gt` é o espelho — e os dois convivem com `eq` na mesma consulta", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .gt("position", 25);
    expect((data as Array<{ name: string }>).map((x) => x.name)).toEqual(["Alfa"]);
  });
});

describe("o adaptador ORDENA", () => {
  it("`.order(asc).limit(1)` traz o de menor valor, não o primeiro que o Postgres devolver", async () => {
    // Sem ordenação real o Postgres devolveria em ordem de heap — que aqui é a
    // ordem de inserção, e daria 'Zulu'. O caso só passa com ORDER BY aplicado.
    const { data } = await db
      .from("crm_pipelines")
      .select("name,position")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();

    expect((data as { name: string } | null)?.name).toBe("Zulu"); // position 10
  });

  it("descendente inverte — a opção `ascending` é lida, não decorativa", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .order("position", { ascending: false })
      .limit(1)
      .maybeSingle();

    expect((data as { name: string } | null)?.name).toBe("Alfa"); // position 30
  });
});

describe("o adaptador distingue os desfechos que o PostgREST distingue", () => {
  it("`maybeSingle` com MAIS DE UMA linha é ERRO — engolir a duplicata esconderia dado incoerente", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .maybeSingle();

    expect(error, "3 funis não-default: tem de reclamar").not.toBeNull();
    expect(data).toBeNull();
  });

  it("`insert().select().single()` devolve a linha criada", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .insert({ organization_id: ORG, name: "Criado", slug: "criado-pelo-adaptador", position: 99 })
      .select("id,name")
      .single();

    expect(error).toBeNull();
    expect((data as { id: string; name: string }).name).toBe("Criado");
    expect((data as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("`insert().select().maybeSingle()` também devolve a linha — a forma que o vencimento usa", async () => {
    // Terceira ausência que o `naoImplementado` denunciou em vez de engolir.
    const { data, error } = await db
      .from("crm_pipelines")
      .insert({ organization_id: ORG, name: "Talvez", slug: "talvez-adaptador", position: 98 })
      .select("id,name")
      .maybeSingle();
    expect(error).toBeNull();
    expect((data as { name: string }).name).toBe("Talvez");
  });

  it("violação de constraint vira `{error}`, NUNCA exceção — o chamador trata desfecho, não catch", async () => {
    // `organization_id` inexistente: viola a FK.
    const { data, error } = await db
      .from("crm_pipelines")
      .insert({
        organization_id: "ada57e00-0000-4000-8000-0000000000ff",
        name: "Órfão",
        slug: "orfao",
        position: 1,
      })
      .select("id")
      .single();

    expect(data).toBeNull();
    expect(error?.message).toMatch(/foreign key|violates/i);
  });
});

describe("UPDATE — implementado depois, e por pressão do próprio adaptador", () => {
  // `update` não existia; `patchContactHandler` o chamou e o adaptador ESTOUROU
  // em vez de devolver vazio. Foi o `naoImplementado` fazendo o trabalho dele:
  // se tivesse devolvido `{data:null,error:null}`, os 7 casos de
  // `contato-consent-e-auditoria.test.ts` teriam ficado VERDES medindo nada.
  it("atualiza só as linhas do filtro", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, position)
       values ($1, 'Antes', 'alvo-do-update', 5) returning id`,
      [ORG],
    );
    const alvo = rows[0]!.id;
    const { error } = await db.from("crm_pipelines").update({ name: "Depois" }).eq("id", alvo);
    expect(error).toBeNull();

    const { rows: depois } = await pool.query<{ name: string }>(
      "select name from crm_pipelines where id = $1",
      [alvo],
    );
    expect(depois[0]!.name).toBe("Depois");

    // E não encostou nos vizinhos — sem o filtro, um UPDATE renomearia a org toda.
    const { rows: vizinho } = await pool.query<{ n: string }>(
      "select count(*) as n from crm_pipelines where organization_id = $1 and name = 'Depois'",
      [ORG],
    );
    expect(vizinho[0]!.n).toBe("1");
  });

  it("`.select().maybeSingle()` devolve a linha ATUALIZADA, não a anterior", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, position)
       values ($1, 'Volta Antes', 'alvo-do-returning', 6) returning id`,
      [ORG],
    );
    const { data, error } = await db
      .from("crm_pipelines")
      .update({ name: "Volta Depois" })
      .eq("id", rows[0]!.id)
      .select("id,name")
      .maybeSingle();
    expect(error).toBeNull();
    expect((data as { name: string }).name).toBe("Volta Depois");
  });

  it("com `.select()`, o await direto devolve AS LINHAS — não null", async () => {
    // ⚠️ Este caso nasceu de um furo que o CI pegou. O repo usa
    // `update().eq(id).eq(campo).select("id")` + `if (linhas.length === 0)` como
    // TRAVA otimista ("um humano mexeu no meio da operação"). Devolvendo `null`,
    // toda escrita bem-sucedida virava conflito: o adaptador afirmava que a
    // trava disparou quando o UPDATE tinha funcionado.
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, position)
       values ($1, 'Trava', 'trava-otimista', 97) returning id`,
      [ORG],
    );
    const { data, error } = await db
      .from("crm_pipelines")
      .update({ name: "Travado" })
      .eq("id", rows[0]!.id)
      .eq("name", "Trava") // a trava: só atualiza se o valor ainda for o lido
      .select("id");
    expect(error).toBeNull();
    expect(Array.isArray(data), "com select, o retorno é uma lista").toBe(true);
    expect((data as unknown[]).length, "uma linha afetada").toBe(1);

    // E quando a trava ATUA (o valor mudou no meio), a lista vem vazia — que é
    // como o chamador detecta o conflito.
    const { data: vazio } = await db
      .from("crm_pipelines")
      .update({ name: "Outro" })
      .eq("id", rows[0]!.id)
      .eq("name", "Trava") // já não é mais
      .select("id");
    expect((vazio as unknown[]).length, "a trava atuou: zero linhas").toBe(0);
  });

  it("SEM `.select()`, `data: null` continua certo — é o que o PostgREST devolve", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .update({ name: "Sem retorno" })
      .eq("organization_id", ORG)
      .eq("slug", "trava-otimista");
    expect(error).toBeNull();
    expect(data).toBeNull();
  });

  it("`update(patch, { count: \"exact\" })` devolve quantas linhas mudou — 1 para quem vence o CAS, 0 para quem perde", async () => {
    // A reivindicação dos webhooks LGPD da Nuvemshop (#6504) é um UPDATE
    // condicional sem `.select()` que lê só `count`. Sem a opção, o adaptador
    // devolvia `count` ausente e todo CAS "perdia" — o teste em Postgres real
    // passaria verde medindo o caminho errado.
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, position)
       values ($1, 'Cas', 'cas-com-contagem', 98) returning id`,
      [ORG],
    );
    const venceu = await db
      .from("crm_pipelines")
      .update({ name: "Cas Vencido" }, { count: "exact" })
      .eq("id", rows[0]!.id)
      .eq("name", "Cas");
    expect(venceu.error).toBeNull();
    expect(venceu.data).toBeNull();
    expect(venceu.count, "o CAS que vence conta 1 linha").toBe(1);

    const perdeu = await db
      .from("crm_pipelines")
      .update({ name: "Outro Cas" }, { count: "exact" })
      .eq("id", rows[0]!.id)
      .eq("name", "Cas"); // já não é mais
    expect(perdeu.error).toBeNull();
    expect(perdeu.count, "o CAS que perde conta 0, não ausente").toBe(0);
  });

  it("filtro que não casa devolve `data: null` SEM erro", async () => {
    const { data, error } = await db
      .from("crm_pipelines")
      .update({ name: "Ninguém" })
      .eq("id", "ada57e00-0000-4000-8000-0000000000fe")
      .select("id")
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});

describe("o adaptador COMPÕE `.or()` — duas chamadas são AND, como o PostgREST", () => {
  // O PostgREST faz `searchParams.append("or", ...)` a cada `.or()` e conjunta
  // as cláusulas com AND. Guardar só a última transformava o segundo filtro no
  // único filtro — e um teste de paginação/claim passaria medindo o conjunto
  // errado. As quatro linhas abaixo cruzam os dois filtros:
  //   A = description.is.null,description.lt.m
  //   B = position.is.null,position.lt.25
  const A = "description.is.null,description.lt.m";
  const B = "position.is.null,position.lt.25";

  it("`.or(A).or(B)` devolve só quem casa os dois, nas duas ordens e pela atualização", async () => {
    await pool.query(
      `insert into crm_pipelines (organization_id, name, slug, is_default, position, description) values
         ($1, 'Or ambos',  'or-ambos',  false, 11, null),
         ($1, 'Or só A',   'or-so-a',   false, 31, null),
         ($1, 'Or só B',   'or-so-b',   false, 16, 'z'),
         ($1, 'Or nenhum', 'or-nenhum', false, 33, 'z')
       on conflict (organization_id, slug) do nothing`,
      [ORG_OR],
    );

    const nomes = async () => {
      const { data, error } = await db
        .from("crm_pipelines")
        .select("name")
        .eq("organization_id", ORG_OR)
        .or(A)
        .or(B);
      expect(error).toBeNull();
      return (data as Array<{ name: string }>).map((x) => x.name).sort();
    };
    // Se o segundo `.or()` sobrescreve o primeiro, B sozinho traria "Or só B"
    // e A sozinho traria "Or só A".
    expect(await nomes(), "A e depois B").toEqual(["Or ambos"]);

    const { data: invertido, error: erroInvertido } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG_OR)
      .or(B)
      .or(A);
    expect(erroInvertido).toBeNull();
    expect(
      (invertido as Array<{ name: string }>).map((x) => x.name).sort(),
      "B e depois A",
    ).toEqual(["Or ambos"]);

    const tocados = async (marca: string) => {
      const { rows } = await pool.query<{ name: string }>(
        "select name from crm_pipelines where organization_id = $1 and description = $2 order by name",
        [ORG_OR, marca],
      );
      return rows.map((r) => r.name);
    };

    const { error: erroAb } = await db
      .from("crm_pipelines")
      .update({ description: "marcado-ab" })
      .eq("organization_id", ORG_OR)
      .or(A)
      .or(B);
    expect(erroAb).toBeNull();
    expect(await tocados("marcado-ab"), "update com A e depois B").toEqual(["Or ambos"]);

    // Volta a fixture ao estado inicial para medir a ordem inversa no UPDATE.
    await pool.query(
      "update crm_pipelines set description = null where organization_id = $1 and slug = 'or-ambos'",
      [ORG_OR],
    );
    const { error: erroBa } = await db
      .from("crm_pipelines")
      .update({ description: "marcado-ba" })
      .eq("organization_id", ORG_OR)
      .or(B)
      .or(A);
    expect(erroBa).toBeNull();
    expect(await tocados("marcado-ba"), "update com B e depois A").toEqual(["Or ambos"]);
  });
});

describe("rpc — argumentos NOMEADOS, como o PostgREST", () => {
  it("chama a função e devolve o valor", async () => {
    // `emit_event` é o que o handler de contatos usa; sem rpc, ele morria no
    // meio e o teste do audit media um caminho que nunca chegou ao fim.
    const r = await (db.rpc as unknown as (n: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(
      "emit_event",
      {
        p_event_type: "contact.updated",
        p_entity_kind: "contact",
        p_entity_id: "ada57e00-0000-4000-8000-0000000000fd",
        p_payload: { fields: ["email"] },
        p_metadata: { request_id: "req-adaptador" },
        p_organization_id: ORG,
      },
    );
    expect(r.error).toBeNull();
  });

  it("função inexistente vira `{error}`, não exceção", async () => {
    const r = await (db.rpc as unknown as (n: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(
      "fn_que_nao_existe_no_schema",
      {},
    );
    expect(r.error?.message).toMatch(/does not exist|não existe/i);
  });
});

describe("o adaptador FILTRA POR CONJUNTO — `in`", () => {
  // Nasceu pelo mesmo mecanismo dos anteriores, e desta vez por pressão de um PR
  // de contribuidor: a cascata de LGPD passou a cancelar a régua do contato
  // anonimizado com `.in("status", STATUS_DA_REGUA_VIVA)`. Um `in` que
  // devolvesse vazio deixaria o invariante VERDE afirmando que a cascata
  // cancelou a régua — "nenhuma régua viva" é o desfecho natural de uma lista
  // vazia.
  it("`in` traz só os do conjunto, e não a tabela inteira", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .in("name", ["Alfa", "Zulu"]);
    expect((data as Array<{ name: string }>).map((x) => x.name).sort()).toEqual(["Alfa", "Zulu"]);
  });

  it("conjunto vazio devolve vazio — e isso É o comportamento, não o adaptador desistindo", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .in("name", []);
    expect(data).toEqual([]);
  });

  it("`in` convive com `eq` na mesma consulta, sem uma anular a outra", async () => {
    const { data } = await db
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .eq("is_default", false)
      .in("name", ["Alfa", "Zulu", "Bravo"]);
    expect((data as Array<{ name: string }>).map((x) => x.name).sort()).toEqual([
      "Alfa",
      "Bravo",
      "Zulu",
    ]);
  });
});

describe("caminho JSON — `metadata->a->>b`, como o PostgREST", () => {
  // Nasceu pelo #5925: a pausa lê e trava por `metadata->ia_retomada->>em`. O
  // adaptador punha o caminho inteiro entre aspas, e o invariante do eco
  // vermelhava com `column ... does not exist` — coisa que o PostgREST aceita.
  it("lê com alias, filtra com `is`/`eq` e trava o UPDATE pelo caminho", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into crm_pipelines (organization_id, name, slug, position, settings)
       values ($1, 'Json A', 'json-a', 40, '{"ia":{"em":"t1"}}'),
              ($1, 'Json B', 'json-b', 41, '{}')
       returning id`,
      [ORG],
    );
    const [a, b] = [rows[0]!.id, rows[1]!.id];

    const { data, error } = await db
      .from("crm_pipelines")
      .select("id, em:settings->ia->>em")
      .eq("id", a)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).toEqual({ id: a, em: "t1" });

    const { data: semMarca } = await db
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", ORG)
      .is("settings->ia->>em", null)
      .in("id", [a, b]);
    expect((semMarca as Array<{ id: string }>).map((x) => x.id)).toEqual([b]);

    // A trava: só escreve se a marca ainda é a lida. Marca velha → zero linhas.
    const { data: velha } = await db
      .from("crm_pipelines")
      .update({ name: "Json A2" })
      .eq("id", a)
      .eq("settings->ia->>em", "t0")
      .select("id");
    expect((velha as unknown[]).length).toBe(0);
    const { data: certa } = await db
      .from("crm_pipelines")
      .update({ name: "Json A2" })
      .eq("id", a)
      .eq("settings->ia->>em", "t1")
      .select("id");
    expect((certa as unknown[]).length).toBe(1);
  });
});

describe("o que NÃO está implementado estoura", () => {
  it("método ausente lança em vez de devolver vazio — vazio silencioso é teste verde medindo nada", () => {
    expect(() => db.from("crm_pipelines").delete()).toThrow(/não está implementado/);
    expect(() => db.from("crm_pipelines").select("id").not("id", "like", "x%")).toThrow(/não está implementado/);
  });
});

describe("neq na leitura — nasceu pelo #6717", () => {
  it("exclui a linha com o valor e mantém as demais", async () => {
    const { data: todas } = await db.from("crm_pipelines").select("id").eq("organization_id", ORG);
    const ids = (todas as Array<{ id: string }>).map((l) => l.id);
    expect(ids.length).toBeGreaterThan(1);
    const { data: semA } = await db
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", ORG)
      .neq("id", ids[0]!);
    expect((semA as Array<{ id: string }>).map((l) => l.id).sort()).toEqual(ids.slice(1).sort());
  });
});

describe("upsert — nasceu pelo redact de LGPD da Nuvemshop", () => {
  it("`upsert` insere e, na colisão do `onConflict`, atualiza só as colunas enviadas", async () => {
    const chave = { organization_id: ORG, external_provider: "nuvemshop", external_id: "adaptador-1" };
    const primeiro = await db
      .from("orders")
      .upsert({ ...chave, status: "paid", ordered_at: "2026-12-01T00:00:00Z", total_cents: 100, currency: "USD", payload: {} }, {
        onConflict: "organization_id,external_provider,external_id",
      });
    expect(primeiro.error).toBeNull();
    const segundo = await db
      .from("orders")
      .upsert({ ...chave, status: "paid", ordered_at: "2026-12-01T00:00:00Z", total_cents: 250, payload: {} }, {
        onConflict: "organization_id,external_provider,external_id",
      });
    expect(segundo.error).toBeNull();

    const { rows } = await pool.query(
      "select total_cents::int as total_cents, currency from orders where organization_id = $1 and external_id = 'adaptador-1'",
      [ORG],
    );
    expect(rows).toEqual([{ total_cents: 250, currency: "USD" }]);
  });
});

describe("limites do PostgREST, opcionais — nasceram pelo redact de LGPD da Nuvemshop", () => {
  const limitado = pgComoSupabase(pool, { maxLinhas: 2, maxItensNoIn: 2 });

  it("`maxLinhas` corta a resposta em silêncio, sem erro", async () => {
    const { data, error } = await limitado.from("crm_pipelines").select("name").eq("organization_id", ORG);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
  });

  it("`.in()` acima de `maxItensNoIn` vira `{error}` 414", async () => {
    const { data, error } = await limitado
      .from("crm_pipelines")
      .select("name")
      .eq("organization_id", ORG)
      .in("name", ["Alfa", "Bravo", "Zulu"]);
    expect(data).toBeNull();
    expect(error?.code).toBe("414");
  });
});
