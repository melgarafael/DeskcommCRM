// @vitest-environment node
/**
 * Desfazer importação (A24): o lado TypeScript só chama `fn_importacao_desfazer` e traduz a
 * resposta. A regra (o que sai, o que fica, a trava e a corrida) é provada contra o Postgres em
 * `tests/invariants/desfazer-importacao-delete-real.test.ts`. Aqui: a org e o lote vão como
 * vieram, a prévia nunca pede para apagar, os erros da função viram códigos e a contagem é a
 * das linhas que a função diz ter apagado.
 */
import { describe, expect, it, vi } from "vitest";

import { DesfazerImportacaoErro, desfazerImportacao, planejarDesfazer } from "@/lib/crm-b2b/import-undo";

const ORG = "22222222-2222-4222-8222-222222222222";
const LOTE = "11111111-1111-4111-8111-111111111111";
const AUTOR = "99999999-9999-4999-8999-999999999999";

function banco(resposta: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn(async () => resposta);
  return { admin: { rpc } as never, rpc };
}

const plano = {
  contatos: ["c1", "c2"],
  pessoas: ["p1"],
  empresas: [],
  mantidos: [{ tipo: "empresa", id: "e1", motivo: "ja_existia" }],
};

describe("desfazer importação (chamada à função do banco)", () => {
  it("a prévia passa org e lote e NÃO pede para apagar", async () => {
    const { admin, rpc } = banco({ data: plano, error: null });
    expect(await planejarDesfazer(admin, { organizationId: ORG, batchId: LOTE })).toEqual(plano);
    expect(rpc).toHaveBeenCalledWith("fn_importacao_desfazer", { p_org: ORG, p_lote: LOTE, p_ator: null, p_apagar: false });
  });

  it("o desfazer pede para apagar, leva o autor e conta o que a função apagou", async () => {
    const { admin, rpc } = banco({ data: plano, error: null });
    const r = await desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR });
    expect(rpc).toHaveBeenCalledWith("fn_importacao_desfazer", { p_org: ORG, p_lote: LOTE, p_ator: AUTOR, p_apagar: true });
    expect(r).toEqual({ apagados: { contatos: 2, pessoas: 1, empresas: 0 }, mantidos: plano.mantidos });
  });

  it.each(["nao_encontrado", "em_andamento", "ja_desfeito"] as const)("erro %s da função vira o mesmo código", async (erro) => {
    const { admin } = banco({ data: { erro }, error: null });
    await expect(desfazerImportacao(admin, { organizationId: ORG, batchId: LOTE, userId: AUTOR })).rejects.toMatchObject({
      codigo: erro,
    });
  });

  it("erro do banco (ou resposta vazia) é falha", async () => {
    const comErro = banco({ data: null, error: { message: "statement timeout" } });
    await expect(planejarDesfazer(comErro.admin, { organizationId: ORG, batchId: LOTE })).rejects.toBeInstanceOf(
      DesfazerImportacaoErro,
    );
    const vazia = banco({ data: null, error: null });
    await expect(planejarDesfazer(vazia.admin, { organizationId: ORG, batchId: LOTE })).rejects.toMatchObject({
      codigo: "falha",
    });
  });
});
