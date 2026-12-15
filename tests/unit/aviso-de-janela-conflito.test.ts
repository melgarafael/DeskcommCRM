import { describe, expect, it } from "vitest";

import { avisarJanelaFechada } from "@/lib/agent-engine/pacing/aviso-de-janela";

/**
 * Só o 23505 do índice `agent_inbox_janela_fechada_aberto_unico` (migration 9723)
 * quer dizer "já havia aviso aberto". Qualquer outro erro sobe intacto: é o
 * chamador (o turno) quem decide engolir, e engolir aqui esconderia, por exemplo,
 * uma coluna que não existe (o defeito de `aviso-de-janela-fecha-no-banco.test.ts`).
 * O caso que prova o 23505 de verdade está em `tests/invariants/aviso-de-janela-um-por-canal.test.ts`.
 */
const BASE = {
  tenantId: "22222222-2222-4222-8222-222222222222",
  channelSessionId: "66666666-6666-4666-8666-666666666666",
  abertura: new Date("2026-08-31T10:00:00.000Z"),
  janela: "7h-22h",
  timezone: "America/Sao_Paulo",
  domingoDesligado: true,
};

function bancoQueFalha(erro: unknown) {
  return {
    query: async () => {
      throw erro;
    },
  };
}

describe("aviso de janela: o que o conflito do índice quer dizer", () => {
  it("controle: o 23505 vira zero avisos criados", async () => {
    const conflito = Object.assign(new Error("duplicate key"), { code: "23505" });
    await expect(avisarJanelaFechada(bancoQueFalha(conflito) as never, BASE)).resolves.toBe(0);
  });

  it("outro erro do banco sobe intacto", async () => {
    const colunaSumiu = Object.assign(new Error('column "resolved_at" does not exist'), { code: "42703" });
    await expect(avisarJanelaFechada(bancoQueFalha(colunaSumiu) as never, BASE)).rejects.toBe(colunaSumiu);
  });

  it("um erro sem forma de objeto também sobe intacto", async () => {
    await expect(avisarJanelaFechada(bancoQueFalha(null) as never, BASE)).rejects.toBeNull();
  });
});
