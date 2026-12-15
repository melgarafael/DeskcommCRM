import { describe, expect, it } from "vitest";

import { containerDoWorker } from "../db/container-do-worker";

/**
 * Com `TEST_DB_WORKERS=N`, cada worker do vitest escolhe o seu container pelo
 * `VITEST_POOL_ID`. A escolha errada não falha alto: dois workers no mesmo banco
 * só aparecem como colisão de fixture intermitente (issue #207). Por isso o que
 * se guarda aqui é a RECUSA fora da faixa, e não só o caminho feliz.
 */
const POOL = "deskcomm-test-db-11:50001 deskcomm-test-db-12:50002 deskcomm-test-db-13:50003";

describe("containerDoWorker", () => {
  it("sem pool é o caminho de sempre: não escolhe nada", () => {
    expect(containerDoWorker(undefined, "1")).toBeNull();
    expect(containerDoWorker("", "1")).toBeNull();
    expect(containerDoWorker("   ", undefined)).toBeNull();
  });

  it("o id N aponta o N-ésimo container, nas duas pontas e no meio", () => {
    expect(containerDoWorker(POOL, "1")).toEqual({ container: "deskcomm-test-db-11", porta: "50001" });
    expect(containerDoWorker(POOL, "2")).toEqual({ container: "deskcomm-test-db-12", porta: "50002" });
    expect(containerDoWorker(POOL, "3")).toEqual({ container: "deskcomm-test-db-13", porta: "50003" });
  });

  it("espaço sobrando nas pontas ou entre os itens não desloca a contagem", () => {
    const solto = "  a:50001   b:50002\tc:50003 ";
    expect(containerDoWorker(solto, "1")).toEqual({ container: "a", porta: "50001" });
    expect(containerDoWorker(solto, "3")).toEqual({ container: "c", porta: "50003" });
    expect(() => containerDoWorker(solto, "4")).toThrow(/fora de 1\.\.3/);
  });

  it("a recusa diz como rodar certo", () => {
    expect(() => containerDoWorker(POOL, "0")).toThrow(/rode por `pnpm test:db`/);
  });

  it("ids distintos dão containers distintos (nenhum par de workers divide banco)", () => {
    const escolhidos = ["1", "2", "3"].map((id) => containerDoWorker(POOL, id)?.container);
    expect(new Set(escolhidos).size).toBe(3);
  });

  it.each([
    ["0", "o vitest devolve 0 quando não há id livre"],
    ["4", "um a mais que o número de containers"],
    [undefined, "fora do vitest"],
    ["abc", "não é número"],
    ["1.5", "não é inteiro"],
    ["-1", "negativo"],
  ])("recusa VITEST_POOL_ID=%s (%s) em vez de cair num container qualquer", (id, _motivo) => {
    expect(() => containerDoWorker(POOL, id)).toThrow(/fora de 1\.\.3/);
  });

  it.each(["so-o-nome", "nome:", ":50001", "nome:1:2"])("recusa item malformado '%s'", (item) => {
    expect(() => containerDoWorker(`${item} outro:50002`, "1")).toThrow(/malformado no item 1/);
  });
});
