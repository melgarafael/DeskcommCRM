import type { QueryResult, QueryResultRow } from "pg";
import { describe, expect, it } from "vitest";

import { emailApareceNaMensagem, lerMensagemDoTurno } from "./email-informado";

/**
 * O E-MAIL SÓ ENTRA SOZINHO QUANDO ESTÁ NA MENSAGEM REAL DO TURNO.
 *
 * Duas peças: a comparação (o e-mail INTEIRO aparece no texto?) e a leitura da
 * mensagem pelos ids que o runtime comprovou. O caminho que as usa é medido em
 * `proposta-de-dado.test.ts` (regra) e `tests/unit/email-aplicado-pela-ferramenta.test.ts`
 * (ferramenta); o SQL contra banco de verdade, em
 * `tests/invariants/nome-informado-e-aviso-de-handoff.test.ts`.
 */
describe("emailApareceNaMensagem", () => {
  it.each([
    ["ana@exemplo.com", "ana@exemplo.com"],
    ["ana@exemplo.com", "  ANA@Exemplo.COM  "],
    ["ana@exemplo.com", "Meu e-mail é ana@exemplo.com."],
    ["ana@exemplo.com", "É ana@exemplo.com!"],
    ["ana@exemplo.com", "pode mandar em <ana@exemplo.com>, obrigada"],
    ["ana@exemplo.com", "e-mail:ana@exemplo.com"],
    ["ana@exemplo.com", "mailto:ana@exemplo.com"],
    ["ana@exemplo.com", "(ana@exemplo.com)"],
    ["ana@exemplo.com", "primeira linha\nana@exemplo.com\núltima"],
    ["ana.souza+crm@exemplo.com.br", "use ana.souza+crm@exemplo.com.br por favor"],
    [" Ana@Exemplo.com ", "ana@exemplo.com"],
  ])("%j está em %j", (email, texto) => {
    expect(emailApareceNaMensagem(email, texto)).toBe(true);
  });

  it.each([
    ["ana@exemplo.com", "Pode mandar para o meu contador"],
    // Trecho de outro endereço não é o endereço.
    ["ana@exemplo.com", "mariana@exemplo.com"],
    ["ana@exemplo.com", "ana@exemplo.com.br"],
    ["ana@exemplo.com", "ana@exemplo.comercial"],
    ["ana@exemplo.com", "ana @exemplo.com"],
    ["ana@exemplo.com", "ana arroba exemplo ponto com"],
    ["ana@exemplo.com", ""],
    ["", "ana@exemplo.com"],
    ["   ", "qualquer texto"],
  ])("%j NÃO está em %j", (email, texto) => {
    expect(emailApareceNaMensagem(email, texto)).toBe(false);
  });
});

describe("lerMensagemDoTurno", () => {
  const ids = {
    organizationId: "org-a",
    contactId: "contato-a",
    conversationId: "conversa-a",
    messageId: "mensagem-a",
    serviceRevision: 3,
  };

  function banco(linhas: Record<string, unknown>[]) {
    const consultas: { sql: string; args: unknown[] }[] = [];
    return {
      consultas,
      async query<R extends QueryResultRow>(sql: string, args: unknown[] = []): Promise<QueryResult<R>> {
        consultas.push({ sql, args });
        return { rows: linhas as R[], command: "", rowCount: linhas.length, oid: 0, fields: [] };
      },
    };
  }

  it("lê o corpo pela organização, contato, conversa, mensagem e revisão do runtime", async () => {
    const db = banco([{ body: "meu e-mail é ana@exemplo.com" }]);
    expect(await lerMensagemDoTurno(db, ids)).toBe("meu e-mail é ana@exemplo.com");
    expect(db.consultas).toHaveLength(1);
    expect(db.consultas[0]!.args).toEqual(["org-a", "contato-a", "conversa-a", "mensagem-a", 3]);
    const sql = db.consultas[0]!.sql;
    // Só mensagem de ENTRADA, de texto, do escopo do turno — e nunca de grupo.
    expect(sql).toContain("m.organization_id=$1");
    expect(sql).toContain("cv.contact_id=$2");
    expect(sql).toContain("cv.id=$3");
    expect(sql).toContain("m.id=$4");
    expect(sql).toContain("m.direction='inbound'");
    expect(sql).toContain("m.type='text'");
    expect(sql).toContain("m.service_revision=$5 and cv.service_revision=$5");
    expect(sql).toContain("not cv.is_group");
  });

  it("mensagem fora do escopo (nenhuma linha) ou sem corpo: null", async () => {
    expect(await lerMensagemDoTurno(banco([]), ids)).toBeNull();
    expect(await lerMensagemDoTurno(banco([{ body: null }]), ids)).toBeNull();
  });
});
