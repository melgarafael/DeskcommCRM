import { describe, expect, it, vi } from "vitest";

import { CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS, type EntradaIgnorada } from "./mensagens-do-aparelho-ignoradas";
import { aparelhoIgnoraEstaMensagem, gravarListaDoCanal, lerListaDoCanal } from "./mensagens-do-aparelho-ignoradas-do-canal";

// O texto REAL que o sistema antigo do cliente manda: muitos espaços e linhas em branco.
const AVISO_REAL =
  "Olá,  \n\n\nMuito prazer ter você aqui!\n\n  Acabamos de receber seu contato e em breve um de nossos\ncolaboradores iniciará seu atendimento.\n\nObrigado";
const contem = (texto: string): EntradaIgnorada => ({ texto, modo: "contem" });

/** Cliente falso: `from().select().eq().eq().maybeSingle()` e o `is` do arquivado. */
function bancoFalso(resposta: { data: unknown; error: { message: string } | null } | "lanca") {
  const filtros: Array<[string, unknown]> = [];
  const cadeia: Record<string, unknown> = {};
  cadeia.select = () => cadeia;
  cadeia.eq = (coluna: string, valor: unknown) => (filtros.push([coluna, valor]), cadeia);
  cadeia.is = (coluna: string, valor: unknown) => (filtros.push([coluna, valor]), cadeia);
  cadeia.maybeSingle = async () => {
    if (resposta === "lanca") throw new Error("rede caiu");
    return resposta;
  };
  const rpc = vi.fn(async () => ({ data: 1, error: null }));
  return { admin: { from: () => cadeia, rpc } as never, filtros, rpc };
}

describe("aparelhoIgnoraEstaMensagem — o que a ingestão chama", () => {
  const meta = (lista: unknown) => ({ data: { metadata: { [CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS]: lista } }, error: null });

  it("lê o canal PELA organização e casa o aviso", async () => {
    const { admin, filtros } = bancoFalso(meta([{ texto: "Acabamos de receber seu contato", modo: "contem" }]));
    await expect(aparelhoIgnoraEstaMensagem(admin, "org-1", "canal-1", AVISO_REAL)).resolves.toBe(true);
    expect(filtros).toContainEqual(["organization_id", "org-1"]);
    expect(filtros).toContainEqual(["id", "canal-1"]);
  });

  it("canal sem lista mantém o comportamento atual", async () => {
    const { admin } = bancoFalso({ data: { metadata: {} }, error: null });
    await expect(aparelhoIgnoraEstaMensagem(admin, "org-1", "canal-1", AVISO_REAL)).resolves.toBe(false);
  });

  it("na dúvida NÃO ignora: erro de leitura, exceção, canal sumido", async () => {
    await expect(aparelhoIgnoraEstaMensagem(bancoFalso({ data: null, error: { message: "boom" } }).admin, "o", "c", AVISO_REAL)).resolves.toBe(false);
    await expect(aparelhoIgnoraEstaMensagem(bancoFalso("lanca").admin, "o", "c", AVISO_REAL)).resolves.toBe(false);
    await expect(aparelhoIgnoraEstaMensagem(bancoFalso({ data: null, error: null }).admin, "o", "c", AVISO_REAL)).resolves.toBe(false);
  });

  it("corpo vazio não paga nem a leitura do canal", async () => {
    const from = vi.fn();
    await expect(aparelhoIgnoraEstaMensagem({ from } as never, "o", "c", "   ")).resolves.toBe(false);
    expect(from).not.toHaveBeenCalled();
  });
});

describe("lerListaDoCanal / gravarListaDoCanal — o que a rota e o MCP chamam", () => {
  it("lê só canal ativo da organização; inexistente = null; erro = 'erro'", async () => {
    const ok = bancoFalso({ data: { metadata: { [CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS]: [{ texto: "a", modo: "contem" }] } }, error: null });
    await expect(lerListaDoCanal(ok.admin, "org-1", "canal-1")).resolves.toEqual([{ texto: "a", modo: "contem" }]);
    expect(ok.filtros).toContainEqual(["archived_at", null]);
    await expect(lerListaDoCanal(bancoFalso({ data: null, error: null }).admin, "o", "c")).resolves.toBeNull();
    await expect(lerListaDoCanal(bancoFalso({ data: null, error: { message: "x" } }).admin, "o", "c")).resolves.toBe("erro");
  });

  it("grava pela RPC atômica, com a organização do chamador", async () => {
    const { admin, rpc } = bancoFalso({ data: null, error: null });
    const lista = [contem("Acabamos de receber seu contato")];
    await expect(gravarListaDoCanal(admin, "org-1", "canal-1", lista)).resolves.toBe("ok");
    expect(rpc).toHaveBeenCalledWith("fn_configurar_mensagens_do_aparelho_ignoradas", {
      p_org: "org-1",
      p_canal: "canal-1",
      p_lista: lista,
    });
  });

  it("zero linhas = inexistente; erro da RPC = 'erro'", async () => {
    const vazio = { rpc: async () => ({ data: 0, error: null }) } as never;
    const falha = { rpc: async () => ({ data: null, error: { message: "x" } }) } as never;
    await expect(gravarListaDoCanal(vazio, "o", "c", [])).resolves.toBe("inexistente");
    await expect(gravarListaDoCanal(falha, "o", "c", [])).resolves.toBe("erro");
  });
});
