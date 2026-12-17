import { describe, expect, it } from "vitest";

import { createSupabaseSilenceSweepDb } from "./silence-sweep";

/**
 * `consultarConversasDoSilencio` — a query REAL de conversas do silêncio, que
 * os dublês de `SilenceSweepDb` dos testes de roteiro passam por cima. Desde o
 * #6458 ela PAGINA por keyset em (`created_at`, `id`) e cada página pede o
 * total EXATO (`count: 'exact'`): uma org com mais conversas que o teto da
 * resposta tinha a varredura servida pela metade, em silêncio. O que se prova
 * aqui é a mecânica da paginação — o teto por página, o cursor emitido da
 * última linha LIDA, a falha alta quando a página repete linhas e o fim
 * provado POR CONTAS (página cortada pelo `max-rows` não é o fim) — não os
 * filtros de negócio (trabalho do Postgres, coberto pelos invariants em SQL
 * cru).
 *
 * O dublê grava a cadeia de chamadas em vez de FILTRAR de verdade (molde de
 * `silence-sweep-cooldown-query.test.ts`), com uma fila de páginas: cada
 * `await` da corrente de `conversations` devolve a próxima página. Página pode
 * ser a lista crua (sem total — a leitura então só termina na página VAZIA)
 * ou `{ rows, count }` (com o total EXATO que o PostgREST declara).
 */
type PaginaDasConversas =
  | Array<{ id: string; created_at: string }>
  | { rows: Array<{ id: string; created_at: string }>; count: number };

function dubleDoAdmin(paginasDasConversas: PaginaDasConversas[]) {
  const chamadas: Array<{ metodo: string; args: unknown[] }> = [];
  let leituras = 0;
  const conversas = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === "then") {
          return (resolve: (value: unknown) => unknown) => {
            leituras += 1;
            const pagina = paginasDasConversas.shift() ?? [];
            resolve(
              Array.isArray(pagina)
                ? { data: pagina, error: null, count: null }
                : { data: pagina.rows, error: null, count: pagina.count },
            );
          };
        }
        return (...args: unknown[]) => {
          chamadas.push({ metodo: String(prop), args });
          return conversas;
        };
      },
    },
  );
  // `consultarFatosDaOrganizacao` (organizations) e qualquer outra tabela: a
  // resposta não importa para o que se prova aqui.
  const outrasTabelas = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === "then")
          return (resolve: (value: unknown) => unknown) => resolve({ data: null, error: null });
        return () => outrasTabelas;
      },
    },
  );
  return {
    admin: {
      from: (tabela: string) => (tabela === "conversations" ? conversas : outrasTabelas),
    } as never,
    chamadas,
    leituras: () => leituras,
  };
}

describe("createSupabaseSilenceSweepDb().loadSilentContactIds — a paginação da leitura de conversas (#6458)", () => {
  const conversa = (id: string, created_at: string) => ({ id, created_at });

  it("lê página após página até a VAZIA — a página curta não prova o fim", async () => {
    const { admin, leituras } = dubleDoAdmin([
      [conversa("c-1", "2026-12-01T10:00:00.000Z"), conversa("c-2", "2026-12-01T11:00:00.000Z")],
      [conversa("c-3", "2026-12-02T10:00:00.000Z")],
      [],
    ]);
    const db = createSupabaseSilenceSweepDb(admin);

    await db.loadSilentContactIds("org-1", "2026-12-15T10:00:00.000Z", []);

    expect(leituras()).toBe(3);
  });

  it("emite o cursor do keyset (`created_at`, `id`) da última linha LIDA", async () => {
    const { admin, chamadas } = dubleDoAdmin([
      [conversa("c-1", "2026-12-01T10:00:00.000Z"), conversa("c-2", "2026-12-01T11:00:00.000Z")],
      [],
    ]);
    const db = createSupabaseSilenceSweepDb(admin);

    await db.loadSilentContactIds("org-1", "2026-12-15T10:00:00.000Z", []);

    const cursores = chamadas.filter((c) => c.metodo === "or").map((c) => c.args[0]);
    expect(cursores).toEqual([
      "created_at.gt.2026-12-01T11:00:00.000Z,and(created_at.eq.2026-12-01T11:00:00.000Z,id.gt.c-2)",
    ]);
    // A ordem GLOBAL da leitura é (`created_at`, `id`) — o mesmo par do cursor.
    const ordens = chamadas.filter((c) => c.metodo === "order").map((c) => c.args[0]);
    expect(ordens).toContain("created_at");
    expect(ordens).toContain("id");
    // O teto da página é o do PostgREST (`max_rows`), não o `.limit` simbólico de antes.
    const limites = chamadas.filter((c) => c.metodo === "limit").map((c) => c.args[0]);
    expect(limites).toContain(1000);
  });

  it("página que não avança falha alto — varredura em laço é pior que varredura parada", async () => {
    const repetida = conversa("c-1", "2026-12-01T10:00:00.000Z");
    const { admin } = dubleDoAdmin([[repetida], [{ ...repetida }], []]);
    const db = createSupabaseSilenceSweepDb(admin);

    await expect(db.loadSilentContactIds("org-1", "2026-12-15T10:00:00.000Z", [])).rejects.toThrow(
      "conversations_page_did_not_advance",
    );
  });

  it("org inteira numa página com o total exato encerra na 1ª chamada — UMA leitura por varredura", async () => {
    const { admin, leituras } = dubleDoAdmin([
      {
        rows: [
          conversa("c-1", "2026-12-01T10:00:00.000Z"),
          conversa("c-2", "2026-12-01T11:00:00.000Z"),
        ],
        count: 2,
      },
    ]);
    const db = createSupabaseSilenceSweepDb(admin);

    await db.loadSilentContactIds("org-1", "2026-12-15T10:00:00.000Z", []);

    // O que resta depois da página é `count - página` = 0: não existe chamada
    // de continuação, nem página vazia de confirmação.
    expect(leituras()).toBe(1);
  });

  it("página cortada com o total exato NÃO é o fim: segue pelo cursor até completar, sem página vazia", async () => {
    // `PGRST_DB_MAX_ROWS` abaixo do dataset: a 1ª página volta cortada (2 de 3),
    // mas o total declarado continua 3 — a leitura não para na página curta;
    // busca a que falta pelo cursor e encerra POR CONTAS (2 chamadas, não 3).
    const { admin, leituras } = dubleDoAdmin([
      {
        rows: [
          conversa("c-1", "2026-12-01T10:00:00.000Z"),
          conversa("c-2", "2026-12-01T11:00:00.000Z"),
        ],
        count: 3,
      },
      { rows: [conversa("c-3", "2026-12-02T10:00:00.000Z")], count: 1 },
    ]);
    const db = createSupabaseSilenceSweepDb(admin);

    await db.loadSilentContactIds("org-1", "2026-12-15T10:00:00.000Z", []);

    expect(leituras()).toBe(2);
  });
});
