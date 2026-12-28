/**
 * A BUSCA DO INBOX ACHA PELO NOME E PELO TELEFONE DO CONTATO (issue #341).
 *
 * ─── O defeito, medido em c5b45b24 ──────────────────────────────────────────
 *
 * `app/api/v1/conversations/_handler.ts:146` filtrava só o corpo da mensagem:
 *
 *     if (q.search) {
 *       const s = q.search.trim().replace(/[%_]/g, (m) => `\\${m}`);
 *       query = query.ilike("last_message_preview", `%${s}%`);
 *     }
 *
 * Sonda por qualquer predicado que alcance o contato — só o keyset do cursor
 * aparece. CONTROLE POSITIVO: `grep contacts` no mesmo arquivo ACHA a linha 28,
 * onde o contato é EMBUTIDO no select. Ou seja, o contato está ali e nenhum
 * filtro casa contra ele — a ausência é real, não sonda cega.
 *
 * Pior: nem o corpo inteiro é buscado. `last_message_preview` é só a ÚLTIMA
 * mensagem da conversa, então "busca por conteúdo" já era menos do que promete.
 *
 * Para um atendente, achar a conversa pelo nome do cliente é o caso mais comum —
 * bem mais que lembrar um trecho literal de mensagem. Com milhares de contatos
 * importados, sem isso a única saída é rolar a lista.
 *
 * ─── Por que dois passos, e não um join ─────────────────────────────────────
 *
 * O PostgREST não filtra por coluna de tabela embutida sem transformar o
 * embed em `!inner`, o que mudaria a semântica da lista inteira (conversa sem
 * contato sumiria). Dois passos preservam isso: uma consulta curta em
 * `contacts` da MESMA organização devolve ids, e o predicado vira
 * `or(preview.ilike, contact_id.in.(...))`.
 *
 * O teto de ids é obrigatório, não zelo: a lista viaja na URL do PostgREST, e
 * uma busca por "a" sem limite estoura a requisição.
 *
 * ─── O passo 1 mudou de lugar (#4326, fatia 1) ──────────────────────────────
 *
 * A "consulta curta em `contacts`" daquele desenho virou `fn_contatos_da_busca`.
 * O motivo é medido e não é gosto: `like`/`ilike` não são `leakproof`, e com RLS
 * na tabela o planejador não pode usá-los como condição de índice, então a
 * consulta lia a organização INTEIRA mesmo com trigrama no lugar. A função faz o
 * mesmo casamento fora da política, checa a organização contra
 * `fn_user_org_ids()` e devolve só ids. A forma do passo 2 é a de sempre.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listConversationsHandler } from "@/app/api/v1/conversations/_handler";

interface Chamada {
  tabela: string;
  metodo: string;
  args: unknown[];
}

/**
 * Dublê que registra a cadeia POR TABELA. Registrar sem a tabela não serviria:
 * metade do conserto é a consulta NOVA em `contacts`, e um registro achatado não
 * distinguiria um `ilike` lá de um `ilike` em `conversations`.
 */
function fakeSupabase(contatosEncontrados: Array<{ id: string }>) {
  const chamadas: Chamada[] = [];
  const client = {
    // A busca de texto virou RPC (#4326): quem casa agora é
    // `fn_contatos_da_busca`, do lado do banco, e devolve ids.
    rpc: (fn: string, args: unknown) => {
      chamadas.push({ tabela: "rpc", metodo: fn, args: [args] });
      return Promise.resolve({
        data: contatosEncontrados.map((c) => ({ contact_id: c.id })),
        error: null,
      });
    },
    from: (tabela: string) => {
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === "then") {
              return (ok: (v: unknown) => unknown) =>
                ok({ data: tabela === "contacts" ? contatosEncontrados : [], error: null });
            }
            return (...args: unknown[]) => {
              chamadas.push({ tabela, metodo: String(prop), args });
              return proxy;
            };
          },
        },
      );
      return proxy;
    },
  };
  return { client: client as never, chamadas };
}

const ctx = {
  organization_id: "org-1",
  requestId: "req-1",
  actor: { type: "user" as const, id: "user-1" },
} as never;

async function buscar(search: string, contatos: Array<{ id: string }> = []) {
  const { client, chamadas } = fakeSupabase(contatos);
  await listConversationsHandler(client, ctx, { limit: 50, search } as never);
  return chamadas;
}

/** Todos os argumentos de string entregues a um método, numa tabela. */
const args = (c: Chamada[], tabela: string, metodo: string) =>
  c
    .filter((x) => x.tabela === tabela && x.metodo === metodo)
    .flatMap((x) => x.args)
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" | ");

beforeEach(() => vi.clearAllMocks());

describe("busca do inbox — o contato entra no predicado", () => {
  it("⭐ o nome do cliente encontra a conversa, mesmo sem aparecer em mensagem nenhuma", async () => {
    const c = await buscar("Maria", [{ id: "contato-maria" }]);

    // 1ª metade: a consulta em contacts existe, é da MESMA organização, e casa
    // pelo nome. Desde a #3918 o campo do nome é a coluna GERADA
    // `busca_sem_acento`, que carrega `display_name`, `name` e
    // `address_book_name` já sem acento e em minúscula — os três campos que o
    // produto usa continuam no OR, só que do lado do banco. Que a coluna é
    // gerada EXATAMENTE dessas três colunas é provado em
    // `tests/invariants/busca-do-inbox-ignora-acento.test.ts`, lendo a expressão
    // de geração no catálogo (aqui só se veria a forma da consulta).
    // A busca por nome deixou de ser um `or=` em `contacts` (que varria a
    // organização inteira sob RLS) e virou uma chamada a `fn_contatos_da_busca`
    // (#4326). O que este dublê pode provar é a FORMA da chamada: organização,
    // termo sem acento e teto. Que a função casa e que ela chega no índice é
    // provado contra o banco, em `tests/invariants/fn-contatos-da-busca-usa-o-indice`.
    const busca = args(c, "rpc", "fn_contatos_da_busca");
    expect(busca, "a busca ainda não chama a função: o nome segue sem caminho").toContain(
      '"p_termo":"maria"',
    );
    expect(
      busca,
      "chamada sem filtro de organização — a função bypassa RLS",
    ).toContain('"p_org":"org-1"');
    expect(
      busca,
      "chamada sem teto: a lista de ids viaja na URL e uma busca por 'a' estoura a requisição",
    ).toContain('"p_limite":');
    expect(
      args(c, "contacts", "or"),
      "voltou a varrer `contacts` com `or=`: é exatamente a consulta que a fatia tirou",
    ).toBe("");

    // 2ª metade: os ids achados entram no predicado da lista, SEM perder o
    // casamento por conteúdo — quem busca um trecho de mensagem continua achando.
    const filtro = args(c, "conversations", "or");
    expect(filtro, "os ids do contato não chegaram ao predicado da lista").toContain(
      "contato-maria",
    );
    expect(filtro, "a busca por conteúdo foi perdida no caminho").toContain(
      "last_message_preview",
    );
  });

  it("⛔ a varredura crua de `contacts` não voltou; o corte de pessoal vai no campo calculado", async () => {
    // A anonimização é direito do titular, e ficha pessoal não entra na busca do
    // Inbox (spec 21). As duas regras passaram para DENTRO de
    // `fn_contatos_da_busca` — o handler não tem mais como aplicá-las, e é
    // `tests/invariants/fn-contatos-da-busca-usa-o-indice` que as prova no banco.
    // O que se prova aqui é o que o handler NÃO pode voltar a fazer: casar
    // nome/telefone em `contacts` (é a varredura que a fatia tirou).
    const c = await buscar("Maria", [{ id: "contato-maria" }]);
    const consultasEmContacts = c.filter((x) => x.tabela === "contacts");

    const metodos = consultasEmContacts.map((x) => x.metodo);
    expect(
      metodos.filter((m) => ["or", "ilike", "like"].includes(m)),
      "o handler voltou a casar texto em `contacts`: a regra de anonimizado/pessoal " +
        "sairia da função e passaria a depender de disciplina no chamador",
    ).toEqual([]);
    // 9765: a exclusão de pessoal deixou de ser uma consulta curta em
    // `contacts` (`org + is_personal + limit` para montar a lista de ids) e
    // virou o eq do campo calculado na própria query de `conversations`.
    expect(
      c.some((x) => x.tabela === "contacts" && x.metodo === "eq" && x.args[0] === "is_personal"),
      "voltou a consultar `contacts.is_personal` para montar a lista de ids",
    ).toBe(false);
    const corte = c.find(
      (x) => x.tabela === "conversations" && x.metodo === "eq" && x.args[0] === "contato_pessoal",
    );
    expect(corte?.args[1], "a exclusão de pessoal saiu da query principal").toBe(false);
  });

  it("telefone com dígitos suficientes também procura o número", async () => {
    const c = await buscar("991234567", [{ id: "contato-tel" }]);
    expect(args(c, "rpc", "fn_contatos_da_busca")).toContain('"p_digitos":["991234567"]');
  });

  it("termo curto de dígitos não vira busca de telefone", async () => {
    // "12" casaria metade da base e devolveria a lista inteira embaralhada —
    // pior que não achar, porque parece que a busca funcionou.
    const c = await buscar("12", []);
    expect(args(c, "rpc", "fn_contatos_da_busca")).toContain('"p_digitos":[]');
  });

  it("sem contato casado, a busca por conteúdo continua funcionando sozinha", async () => {
    const c = await buscar("orçamento", []);
    const conv = c.filter((x) => x.tabela === "conversations");
    const texto = JSON.stringify(conv);
    expect(texto).toContain("last_message_preview");
    // Sem ids, um `contact_id.in.()` vazio viraria SQL inválido no PostgREST.
    expect(texto, "montou um `in` vazio, que o PostgREST recusa").not.toContain("contact_id.in.()");
  });

  it("sem termo de busca, o corte de pessoal vai no campo calculado, sem consulta em contacts", async () => {
    // Spec 21 + 9765: a lista exclui conversa de pessoal via
    // `.eq("contato_pessoal", false)` na query de `conversations` (campo
    // calculado com coalesce), sem a antiga consulta curta em `contacts`
    // (org + `is_personal` + teto). O que continua proibido é consulta DIRIGIDA
    // PELA BUSCA sem termo: nenhum `or`/`ilike` de nome/telefone em contacts.
    const { client, chamadas } = fakeSupabase([]);
    await listConversationsHandler(client, ctx, { limit: 50 } as never);
    const emContatos = chamadas.filter((x) => x.tabela === "contacts");
    const texto = JSON.stringify(emContatos);
    expect(texto, "busca por nome/telefone sem termo").not.toContain("display_name");
    expect(texto, "busca por telefone sem termo").not.toContain("phone_number");
    expect(
      chamadas.some((x) => x.tabela === "contacts" && x.metodo === "eq" && x.args[0] === "is_personal"),
      "a antiga consulta de ids pessoais em contacts voltou",
    ).toBe(false);
    // O corte novo tem escopo de organização na MESMA query principal.
    const eqsConversas = chamadas
      .filter((x) => x.tabela === "conversations" && x.metodo === "eq")
      .map((x) => [x.args[0], x.args[1]]);
    expect(eqsConversas).toContainEqual(["organization_id", "org-1"]);
    expect(eqsConversas).toContainEqual(["contato_pessoal", false]);
  });
});

describe("a tela promete o que a busca entrega", () => {
  it("o campo não diz mais 'Buscar mensagens'", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fonte = readFileSync(
      join(process.cwd(), "components/inbox/InboxFilters.tsx"),
      "utf8",
    );
    // Controle positivo: a sonda tem de achar o placeholder onde ele está.
    expect(fonte).toContain("placeholder=");
    expect(
      /Buscar mensagens/.test(fonte),
      "o campo promete só mensagens enquanto a busca já cobre nome e telefone",
    ).toBe(false);
  });
});
