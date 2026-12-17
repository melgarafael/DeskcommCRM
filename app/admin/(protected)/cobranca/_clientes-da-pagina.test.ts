import { expect, it } from "vitest";

import { lerClientesDaPagina } from "./_clientes-da-pagina";

/**
 * Dublê do PostgREST com contagem exata: faixa que começa depois do total
 * devolve `PGRST103`, como o banco de verdade. `falha` simula outro erro.
 */
function banco(total: number, falha?: { code: string }) {
  const faixas: Array<[number, number]> = [];
  const admin = {
    from: () => ({
      select: (_colunas: string, opcoes?: { head?: boolean }) => {
        if (opcoes?.head) return Promise.resolve({ count: total, error: null });
        const consulta = {
          order: () => consulta,
          range: (de: number, ate: number) => {
            faixas.push([de, ate]);
            if (falha) return Promise.resolve({ data: null, count: null, error: falha });
            if (de > 0 && de >= total) {
              return Promise.resolve({ data: null, count: null, error: { code: "PGRST103" } });
            }
            const linhas = Array.from({ length: Math.min(ate + 1, total) - de }, (_, i) => ({
              id: `org-${de + i}`,
            }));
            return Promise.resolve({ data: linhas, count: total, error: null });
          },
        };
        return consulta;
      },
    }),
  };
  return { admin: admin as never, faixas };
}

it("página além do fim abre a última página, em vez de devolver erro", async () => {
  const { admin, faixas } = banco(25);
  const lido = await lerClientesDaPagina(admin, 99, 20);

  expect(lido.error).toBeNull();
  expect(lido.pagina).toBe(2);
  expect(lido.count).toBe(25);
  expect(lido.data).toHaveLength(5);
  expect(faixas).toEqual([
    [1960, 1979],
    [20, 39],
  ]);
});

it("lista vazia com página além do fim abre a página 1, sem erro", async () => {
  const { admin } = banco(0);
  const lido = await lerClientesDaPagina(admin, 3, 20);

  expect(lido.error).toBeNull();
  expect(lido.pagina).toBe(1);
  expect(lido.data).toEqual([]);
});

it("página que existe é lida uma vez só, na faixa pedida", async () => {
  const { admin, faixas } = banco(25);
  const lido = await lerClientesDaPagina(admin, 2, 20);

  expect(lido.pagina).toBe(2);
  expect(lido.data).toHaveLength(5);
  expect(faixas).toEqual([[20, 39]]);
});

it("outro erro de leitura continua chegando a quem chamou", async () => {
  const { admin, faixas } = banco(25, { code: "42501" });
  const lido = await lerClientesDaPagina(admin, 1, 20);

  expect(lido.error?.code).toBe("42501");
  expect(faixas).toHaveLength(1);
});
