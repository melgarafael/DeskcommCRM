import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O LEITOR dos atalhos externos (C6): roda em toda tela de `/app`, então NUNCA
 * lança. Valor que não é JSON, JSON que não é lista, item inválido no meio da
 * lista e itens além do limite viram "só os válidos, no máximo 3", com o motivo
 * no log estruturado — o menu desenha normalmente com o que sobrou.
 */
const mocks = vi.hoisted(() => ({ valorDaInstalacao: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: mocks.valorDaInstalacao }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { atalhosDoMenu, invalidarAtalhosDoMenu } from "./atalhos-do-menu-leitura";

const A = { nome: "Central de ajuda", url: "https://ajuda.exemplo.test/" };
const B = { nome: "Faturas", url: "https://faturas.exemplo.test/" };
const C = { nome: "Status", url: "https://status.exemplo.test/" };
const D = { nome: "Portal", url: "https://portal.exemplo.test/" };
const E = { nome: "Loja", url: "https://loja.exemplo.test/" };

function gravado(valor: string, fonte: "banco" | "ambiente" = "banco") {
  mocks.valorDaInstalacao.mockResolvedValue({ valor, fonte });
}

describe("atalhosDoMenu (leitor)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A memória de 30 s é por processo: cada caso começa sem ela.
    invalidarAtalhosDoMenu();
  });

  it("valor que não é JSON → nenhum atalho, nunca lança, e loga", async () => {
    gravado("{isto não é json");
    await expect(atalhosDoMenu()).resolves.toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("não é JSON"), expect.any(Object));
  });

  it("JSON que não é lista → nenhum atalho, e loga", async () => {
    gravado(JSON.stringify({ nome: A.nome, url: A.url }));
    await expect(atalhosDoMenu()).resolves.toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("não é lista"), expect.any(Object));
  });

  it("um item inválido entre dois válidos → só os dois válidos, e loga o índice", async () => {
    gravado(JSON.stringify([A, { nome: "Ruim", url: "javascript:alert(1)" }, B]));
    await expect(atalhosDoMenu()).resolves.toEqual([A, B]);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining("item gravado inválido"),
      expect.objectContaining({ indice: 1 }),
    );
  });

  it("5 itens → os 3 primeiros, e loga", async () => {
    gravado(JSON.stringify([A, B, C, D, E]));
    await expect(atalhosDoMenu()).resolves.toEqual([A, B, C]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("limite"), expect.objectContaining({ gravados: 5 }));
  });

  it("só o banco vale: valor vindo do ambiente é ignorado", async () => {
    gravado(JSON.stringify([A]), "ambiente");
    await expect(atalhosDoMenu()).resolves.toEqual([]);
  });

  it("banco que falha → nenhum atalho, sem lançar, e a falha não fica na memória", async () => {
    mocks.valorDaInstalacao.mockRejectedValueOnce(new Error("transporte caiu"));
    await expect(atalhosDoMenu()).resolves.toEqual([]);
    gravado(JSON.stringify([A]));
    await expect(atalhosDoMenu()).resolves.toEqual([A]);
  });

  it("a memória dura até a invalidação: a releitura depois de gravar vê o valor novo", async () => {
    gravado(JSON.stringify([A]));
    await expect(atalhosDoMenu()).resolves.toEqual([A]);
    gravado(JSON.stringify([A, B]));
    await expect(atalhosDoMenu()).resolves.toEqual([A]); // ainda na memória
    expect(mocks.valorDaInstalacao).toHaveBeenCalledTimes(1);
    invalidarAtalhosDoMenu();
    await expect(atalhosDoMenu()).resolves.toEqual([A, B]);
  });
});
