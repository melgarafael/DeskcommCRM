import { describe, expect, it } from "vitest";

import { CHANNEL_CAPABILITIES } from "@/lib/channels/capabilities";

import { conversaSemMensagemAnterior, type ClienteDeLeitura } from "./abre-conversa";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";

/** O mínimo do PostgREST que a conta encadeia: `select().eq().eq()` e o `await`. */
function bancoFalso(resultado: { count: number | null; error?: { message: string } | null }) {
  const filtros: Array<[string, unknown]> = [];
  const tabelas: string[] = [];
  const opcoesDeSelect: Array<{ count?: string; head?: boolean }> = [];
  const consulta = {
    select(_colunas: string, opcoes?: { count?: string; head?: boolean }) {
      if (opcoes) opcoesDeSelect.push(opcoes);
      return consulta;
    },
    eq(coluna: string, valor: unknown) {
      filtros.push([coluna, valor]);
      return consulta;
    },
    then<T>(ok: (v: { count: number | null; error: unknown }) => T) {
      return Promise.resolve({ count: resultado.count, error: resultado.error ?? null }).then(ok);
    },
  };
  const db = {
    from(tabela: string) {
      tabelas.push(tabela);
      return consulta;
    },
  } as unknown as ClienteDeLeitura;
  return { db, filtros, tabelas, opcoesDeSelect };
}

describe("conversaSemMensagemAnterior — a marca da conversa nova (#5893)", () => {
  it("conversa sem mensagem nenhuma MARCA (a primeira saída abre a conversa)", async () => {
    const falso = bancoFalso({ count: 0 });
    await expect(
      conversaSemMensagemAnterior(falso.db, { organizationId: ORG, conversationId: CONVERSA }),
    ).resolves.toBe(true);
    expect(falso.tabelas).toEqual(["messages"]);
    // A conta é `head: true` com `count: exact`: trazer linhas para contar em JS
    // seria carregar o histórico da conversa para responder sim/não.
    expect(falso.opcoesDeSelect).toEqual([{ count: "exact", head: true }]);
  });

  it("conversa que JÁ tem mensagem não marca — resposta nunca conta", async () => {
    const falso = bancoFalso({ count: 1 });
    await expect(
      conversaSemMensagemAnterior(falso.db, { organizationId: ORG, conversationId: CONVERSA }),
    ).resolves.toBe(false);
  });

  it("filtra organização E conversa — a leitura não vaza entre tenants", async () => {
    const falso = bancoFalso({ count: 0 });
    await conversaSemMensagemAnterior(falso.db, { organizationId: ORG, conversationId: CONVERSA });
    expect(falso.filtros).toEqual([
      ["organization_id", ORG],
      ["conversation_id", CONVERSA],
    ]);
  });

  it("leitura que falha NÃO marca: o aviso nunca exagera por omissão", async () => {
    const falso = bancoFalso({ count: null, error: { message: "connection reset" } });
    await expect(
      conversaSemMensagemAnterior(falso.db, { organizationId: ORG, conversationId: CONVERSA }),
    ).resolves.toBe(false);
  });

  it("a matriz de canais continua sendo a fonte de quem corre risco de ban", () => {
    // A pergunta do aviso é a CAPACIDADE, não o nome do provider — este caso
    // guarda que a matriz (usada em `ritmo-de-conversas-novas`) tem os dois
    // lados: sem um provider com `banRisk: false`, o caso "não avisa" daquele
    // arquivo não teria como ser exercitado.
    const riscos = Object.values(CHANNEL_CAPABILITIES).map((c) => c.banRisk);
    expect(riscos).toContain(true);
    expect(riscos).toContain(false);
  });
});
