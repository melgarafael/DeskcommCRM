import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  getConversationHandler,
  listConversationsHandler,
} from "@/app/api/v1/conversations/_handler";
import { ApiError } from "@/lib/api/types";
import { podeVerPessoal } from "@/lib/inbox/pessoal";

/**
 * A ABA PESSOAL GANHA DONO (issue #4434).
 *
 * Hoje o contato marcado como pessoal é invisível para TODO MUNDO, inclusive
 * para quem marcou: a lista exclui, a busca fixa `is_personal = false`, a
 * contagem herda, o link direto dá 404 e o envio dá 403. O recorte aprovado faz
 * quem marcou ler e responder o SEU — e mais ninguém. `admin` e `manager` NÃO
 * são exceção: aqui a porta esquecida não expõe "um registro", expõe conversa
 * de família.
 *
 * Contato marcado antes desta feature (dono nulo) segue invisível para todos,
 * inclusive `admin`, até alguém marcar de novo e adotar.
 *
 * ─── AS TRÊS SABOTAGENS (medidas, uma por porta) ───────────────────────────
 * 1. ADMIN ENTRANDO. `if (actor.role === "admin") return true` em
 *    `lib/inbox/pessoal.ts` → caem os 4 casos de régua/link direto ("admin não
 *    lê", "legado fechado", "admin recebe 404", "legado não abre"). A LISTA
 *    continua vazia para o admin mesmo assim, e isso é de propósito: ela não
 *    passa por `podeVerPessoal`, passa pela primitiva escopada no banco — para
 *    furar a lista seria preciso acrescentar `verTodos` lá, e é justamente por
 *    isso que a primitiva não recebe papel. No ENVIO a sabotagem equivalente é
 *    `autorizado = humano` (largar a comparação com o dono): caem "admin não
 *    envia" e "gerente não envia".
 * 2. BUSCA SEM DONO. Trocar `p_dono: querPessoal ? atorHumanoId : null` por
 *    `p_dono: null` na chamada a `fn_contatos_da_busca` (#4326) → cai "o dono
 *    procura Mãe e a busca não nomeia o do colega" (o `contact_id.in.` passa a
 *    listar `ct-colega`). Medido em 17/11 no head b0889fb40.
 * 3. CONTAGEM ESQUECIDA. Trocar `countExact(auxiliares, user.id)` por
 *    `countExact()` (ou soltar o `contato_dono_pessoal` do par de eqs da
 *    fábrica) → cai "a contagem pessoal usa o dono da sessão" e "as outras
 *    contagens continuam excluindo pessoal".
 *
 * Linha para reverter: `lib/inbox/pessoal.ts`,
 * `app/api/v1/conversations/_handler.ts`, `.../counts/route.ts`,
 * `app/api/v1/messages/_handler.ts`.
 *
 * ⚠️ Nenhum dado de conversa real aqui: nomes e números são fictícios, de
 * propósito — teste não é lugar de conteúdo pessoal.
 */

const RAIZ = process.cwd();
const fonte = (...partes: string[]) => fs.readFileSync(path.join(RAIZ, ...partes), "utf8");
const semComentarios = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ORG = "11111111-1111-4111-8111-111111111111";
const DONO = "22222222-2222-4222-8222-222222222222";
const COLEGA = "33333333-3333-4333-8333-333333333333";
const ADMIN = "44444444-4444-4444-8444-444444444444";

type Linha = Record<string, unknown>;

interface Resposta {
  data: Linha[] | Linha | null;
  error: null;
  count?: number;
}

interface Registro {
  tabela: string;
  eq: Array<[string, unknown]>;
  em: Array<[string, unknown[]]>;
  nao: Array<[string, string, string]>;
  ou: string[];
}

/**
 * Um banco de mentira que AVALIA os `eq`/`in`/`is` contra as linhas.
 *
 * Não é um espião de chamadas: é um filtro de verdade, com igualdade — o que
 * basta para a pergunta desta feature ("de quem é este pessoal?"). Os operadores
 * que a régua não usa para decidir dono (`or`, `ilike`) só são registrados, e é
 * o registro que prova qual consulta a busca montaria.
 */
function bancoDeMentira(tabelas: Record<string, Linha[]>) {
  const registros: Registro[] = [];

  function daTabela(tabela: string) {
    const registro: Registro = { tabela, eq: [], em: [], nao: [], ou: [] };
    registros.push(registro);
    let linhas = [...(tabelas[tabela] ?? [])];

    const api = {} as {
      select: (cols?: unknown, opts?: unknown) => typeof api;
      eq: (col: string, val: unknown) => typeof api;
      in: (col: string, vals: unknown[]) => typeof api;
      is: (col: string, val: unknown) => typeof api;
      not: (col: string, op: string, val: string) => typeof api;
      or: (expr: string) => typeof api;
      ilike: (col: string, val: string) => typeof api;
      like: (col: string, val: string) => typeof api;
      gte: (col: string, val: unknown) => typeof api;
      gt: (col: string, val: unknown) => typeof api;
      lt: (col: string, val: unknown) => typeof api;
      order: (col: string, opts?: unknown) => typeof api;
      limit: (n: number) => typeof api;
      maybeSingle: () => Promise<Resposta>;
      then: (ok: (v: Resposta) => unknown, no?: (e: unknown) => unknown) => Promise<unknown>;
    };

    const proprio = () => api;

    api.select = () => proprio();
    api.eq = (col, val) => {
      registro.eq.push([col, val]);
      linhas = linhas.filter((l) => l[col] === val);
      return proprio();
    };
    api.in = (col, vals) => {
      registro.em.push([col, vals]);
      linhas = linhas.filter((l) => vals.includes(l[col]));
      return proprio();
    };
    api.is = (col, val) => {
      linhas = linhas.filter((l) => (l[col] ?? null) === val);
      return proprio();
    };
    api.not = (col, op, val) => {
      registro.nao.push([col, op, val]);
      return proprio();
    };
    api.or = (expr) => {
      registro.ou.push(expr);
      return proprio();
    };
    // A busca por nome/telefone não é o que decide dono; ela é registrada (o
    // `or` acima) e as linhas voltam como o PostgREST devolveria depois dos
    // `eq` — é o suficiente para saber QUAIS ids a busca pediria.
    api.ilike = () => proprio();
    api.like = () => proprio();
    api.gte = () => proprio();
    api.gt = () => proprio();
    api.lt = () => proprio();
    api.order = () => proprio();
    api.limit = (n) => {
      linhas = linhas.slice(0, n);
      return proprio();
    };
    api.maybeSingle = async () => ({ data: linhas[0] ?? null, error: null });
    api.then = (ok, no) =>
      Promise.resolve({ data: linhas, error: null, count: linhas.length }).then(ok, no);

    return api;
  }

  return {
    // O handler usa o client admin/service role: `from` é a única superfície.
    // `rpc` emula `fn_contatos_da_busca` (#4326): a busca do Inbox casa o termo
    // dentro do banco, e a régua de pessoal/dono vai como ARGUMENTO. O dublê
    // AVALIA `p_pessoal`/`p_dono` contra as linhas — é o que deixa a SABOTAGEM 2
    // (largar o dono) visível como `ct-colega` no `contact_id.in.`.
    client: {
      from: daTabela,
      rpc: (fn: string, args: Record<string, unknown>) => {
        registros.push({ tabela: `rpc:${fn}`, eq: Object.entries(args), em: [], nao: [], ou: [] });
        const termo = String(args.p_termo ?? "").replace(/%/g, "");
        const casados = (tabelas.contacts ?? []).filter(
          (c) =>
            c.organization_id === args.p_org &&
            c.is_anonymized === false &&
            c.is_personal === (args.p_pessoal ?? false) &&
            (args.p_dono == null || c.personal_owner_user_id === args.p_dono) &&
            String(c.busca_sem_acento ?? "").includes(termo),
        );
        return Promise.resolve({ data: casados.map((c) => ({ contact_id: c.id })), error: null });
      },
    } as never,
    registros,
  };
}

const CONTATOS: Linha[] = [
  {
    id: "ct-mae",
    organization_id: ORG,
    is_personal: true,
    personal_owner_user_id: DONO,
    is_anonymized: false,
    is_merged_into: null,
    display_name: "Mãe (fictícia)",
    busca_sem_acento: "mae (ficticia)",
    phone_number: "+5511900000001",
  },
  {
    id: "ct-colega",
    organization_id: ORG,
    is_personal: true,
    personal_owner_user_id: COLEGA,
    is_anonymized: false,
    is_merged_into: null,
    display_name: "Mãe do colega (fictícia)",
    busca_sem_acento: "mae do colega (ficticia)",
    phone_number: "+5511900000002",
  },
  {
    // Legado: marcado antes da coluna existir. Invisível para TODOS.
    id: "ct-legado",
    organization_id: ORG,
    is_personal: true,
    personal_owner_user_id: null,
    is_anonymized: false,
    is_merged_into: null,
    display_name: "Mãe antiga (fictícia)",
    busca_sem_acento: "mae antiga (ficticia)",
    phone_number: "+5511900000003",
  },
  {
    id: "ct-cliente",
    organization_id: ORG,
    is_personal: false,
    personal_owner_user_id: null,
    is_anonymized: false,
    is_merged_into: null,
    display_name: "Cliente (fictício)",
    busca_sem_acento: "cliente (ficticio)",
    phone_number: "+5511900000004",
  },
];

const CONVERSAS: Linha[] = [
  {
    id: "cv-mae",
    organization_id: ORG,
    contact_id: "ct-mae",
    // Campo calculado 9765: pessoal da MÃE, dono = DONO.
    contato_pessoal: true,
    contato_dono_pessoal: DONO,
    status: "closed",
    channel_session_id: "cs-1",
    last_message_at: "2026-11-12T10:00:00.000Z",
    last_message_preview: "mensagem fictícia 1",
    contacts: CONTATOS[0],
  },
  {
    id: "cv-colega",
    organization_id: ORG,
    contact_id: "ct-colega",
    contato_pessoal: true,
    contato_dono_pessoal: COLEGA,
    status: "closed",
    channel_session_id: "cs-1",
    last_message_at: "2026-11-12T11:00:00.000Z",
    last_message_preview: "mensagem fictícia 2",
    contacts: CONTATOS[1],
  },
  {
    id: "cv-legado",
    organization_id: ORG,
    contact_id: "ct-legado",
    // Dono nulo: o campo calculado não casa ninguém (eq contato_dono = id).
    contato_pessoal: true,
    contato_dono_pessoal: null,
    status: "closed",
    channel_session_id: "cs-1",
    last_message_at: "2026-11-12T12:00:00.000Z",
    last_message_preview: "mensagem fictícia 3",
    contacts: CONTATOS[2],
  },
  {
    id: "cv-cliente",
    organization_id: ORG,
    contact_id: "ct-cliente",
    contato_pessoal: false,
    contato_dono_pessoal: null,
    status: "open",
    channel_session_id: "cs-1",
    last_message_at: "2026-11-12T13:00:00.000Z",
    last_message_preview: "mensagem fictícia 4",
    contacts: CONTATOS[3],
  },
];

function ctxDe(actor: { type: string; id: string; role?: string }): never {
  return {
    organization_id: ORG,
    requestId: "req-1",
    idioma: "pt-BR",
    actor,
  } as never;
}

const TABELAS = () => ({
  contacts: CONTATOS.map((c) => ({ ...c })),
  conversations: CONVERSAS.map((c) => ({ ...c })),
});

function banco() {
  return bancoDeMentira(TABELAS());
}

const idsDas = (lista: { conversations: Array<{ id: string }> }) =>
  lista.conversations.map((c) => c.id).sort();

// ---------------------------------------------------------------------------
// A régua
// ---------------------------------------------------------------------------

describe("podeVerPessoal — a única entrada é ser o dono da marca", () => {
  const pessoalDoDono = { is_personal: true, personal_owner_user_id: DONO };

  it("o dono lê o seu, em qualquer papel", () => {
    expect(podeVerPessoal({ type: "user", id: DONO }, pessoalDoDono)).toBe(true);
    expect(podeVerPessoal({ type: "user", id: DONO, role: "manager" }, pessoalDoDono)).toBe(true);
  });

  it("o ADMIN não lê o pessoal do colega — papel não é titularidade", () => {
    // A sabotagem 1 mora aqui: no desenho do PR #4187 o `admin` via todos.
    expect(podeVerPessoal({ type: "user", id: ADMIN, role: "admin" }, pessoalDoDono)).toBe(false);
    expect(podeVerPessoal({ type: "user", id: COLEGA, role: "manager" }, pessoalDoDono)).toBe(
      false,
    );
    expect(podeVerPessoal({ type: "user", id: COLEGA, role: "agent" }, pessoalDoDono)).toBe(false);
  });

  it("contato legado (sem dono) fica fechado para todos, inclusive admin", () => {
    const legado = { is_personal: true, personal_owner_user_id: null };
    expect(podeVerPessoal({ type: "user", id: DONO }, legado)).toBe(false);
    expect(podeVerPessoal({ type: "user", id: ADMIN, role: "admin" }, legado)).toBe(false);
  });

  it("token e agente de IA nunca alcançam, nem com o id do dono", () => {
    expect(podeVerPessoal({ type: "api_token", id: DONO }, pessoalDoDono)).toBe(false);
    expect(podeVerPessoal({ type: "ai_agent", id: DONO, role: "agent" }, pessoalDoDono)).toBe(
      false,
    );
  });

  it("contato comum é de todo mundo (a régua só existe para pessoal)", () => {
    const comum = { is_personal: false, personal_owner_user_id: null };
    expect(podeVerPessoal({ type: "user", id: COLEGA }, comum)).toBe(true);
    expect(podeVerPessoal({ type: "api_token", id: "tok" }, comum)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Porta 1 — a lista
// ---------------------------------------------------------------------------

describe("porta 1: a lista da aba Pessoal tem dono", () => {
  it("o dono vê o seu; não vê o do colega nem o legado", async () => {
    const { client } = banco();
    const r = await listConversationsHandler(client, ctxDe({ type: "user", id: DONO }), {
      limit: 50,
      pessoais: true,
    } as never);
    expect(idsDas(r)).toEqual(["cv-mae"]);
  });

  it("o colega vê o DELE, não o do dono", async () => {
    const { client } = banco();
    const r = await listConversationsHandler(client, ctxDe({ type: "user", id: COLEGA }), {
      limit: 50,
      pessoais: true,
    } as never);
    expect(idsDas(r)).toEqual(["cv-colega"]);
  });

  it("o admin NÃO vê o pessoal de ninguém: a aba dele vem vazia", async () => {
    const { client } = banco();
    const r = await listConversationsHandler(
      client,
      ctxDe({ type: "user", id: ADMIN, role: "admin" }),
      { limit: 50, pessoais: true } as never,
    );
    expect(r.conversations).toEqual([]);
    expect(r.has_more).toBe(false);
  });

  it("token de API não lista pessoal nem pedindo a aba", async () => {
    const { client } = banco();
    const r = await listConversationsHandler(client, ctxDe({ type: "api_token", id: "tok-1" }), {
      limit: 50,
      pessoais: true,
    } as never);
    expect(r.conversations).toEqual([]);
  });

  it("as abas de TRABALHO continuam sem pessoal (spec 21 preservada)", async () => {
    const { client, registros } = banco();
    const r = await listConversationsHandler(client, ctxDe({ type: "user", id: DONO }), {
      limit: 50,
    } as never);
    // O dublê filtra de verdade pelo campo calculado: só a conversa comum passa
    // — as três pessoais (dono, colega, legado) ficam fora da lista de trabalho.
    expect(idsDas(r)).toEqual(["cv-cliente"]);
    const principal = registros.find((reg) => reg.tabela === "conversations");
    // Novo contrato (9765): o corte é o eq do campo calculado, sem lista de ids
    // e sem `not contact_id in (...)`.
    expect(principal?.eq).toContainEqual(["contato_pessoal", false]);
    expect(principal?.nao.some(([col]) => col === "contact_id")).toBe(false);
    expect(principal?.em.some(([col]) => col === "contact_id")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Porta 2 — a busca
// ---------------------------------------------------------------------------

describe("porta 2: a busca funciona DENTRO da aba, e só no próprio", () => {
  it("o dono procura \"Mãe\" e a busca não nomeia o contato do colega", async () => {
    const { client, registros } = banco();
    const r = await listConversationsHandler(client, ctxDe({ type: "user", id: DONO }), {
      limit: 50,
      pessoais: true,
      search: "Mãe",
    } as never);

    // O termo casa os três "Mãe" fictícios da organização; a régua de dono é
    // quem separa. Se o filtro de dono sair da busca (SABOTAGEM 2), o id do
    // contato do colega aparece aqui — e é isso que este caso acusa.
    const busca = registros.filter((reg) => reg.tabela === "conversations").flatMap((reg) => reg.ou);
    expect(busca.join(" | ")).toContain("contact_id.in.(ct-mae)");
    expect(busca.join(" | ")).not.toContain("ct-colega");
    expect(busca.join(" | ")).not.toContain("ct-legado");
    expect(idsDas(r)).toEqual(["cv-mae"]);
  });

  it("a subconsulta de contatos pede o dono junto com is_personal", () => {
    const LISTA = semComentarios(fonte("app", "api", "v1", "conversations", "_handler.ts"));
    // As DUAS pontas (ficha principal e telefone extra) filtram pelo mesmo
    // booleano da lista e, dentro da aba, pelo dono.
    // Desde o #4326 o casamento mora em `fn_contatos_da_busca`: o handler passa o
    // MESMO booleano da lista e o dono, e a função aplica os dois nas TRÊS pontas
    // (nome, telefone principal, telefone extra).
    expect(LISTA).toMatch(/p_pessoal:\s*querPessoal/);
    expect(LISTA).toMatch(/p_dono:\s*querPessoal\s*\?\s*atorHumanoId\s*:\s*null/);
    const dir = path.join(process.cwd(), "supabase", "migrations");
    const arq = fs.readdirSync(dir).find((n) => /_busca_de_contatos_usa_o_indice\.sql$/.test(n));
    expect(arq, "a migration de fn_contatos_da_busca sumiu").toBeDefined();
    const FUNCAO = fs.readFileSync(path.join(dir, arq as string), "utf8");
    expect(FUNCAO.match(/c\.is_personal = v_pessoal/g) ?? []).toHaveLength(3);
    expect(
      FUNCAO.match(/\(p_dono is null or c\.personal_owner_user_id = p_dono\)/g) ?? [],
    ).toHaveLength(3);
    expect(FUNCAO).not.toMatch(/c\.is_personal = false/);
    // Ninguém pode voltar a FIXAR `false` numa ponta e deixar a outra invertida.
    expect(LISTA).not.toMatch(/\.eq\("(?:contacts\.)?is_personal",\s*false\)/);
  });
});

// ---------------------------------------------------------------------------
// Porta 3 — a contagem
// ---------------------------------------------------------------------------

describe("porta 3: a contagem nasce do MESMO conjunto da lista", () => {
  const CONTAS = semComentarios(
    fonte("app", "api", "v1", "conversations", "counts", "route.ts"),
  );

  it("a contagem pessoal passa o dono da sessão para a fábrica e emite os dois eqs", () => {
    // Novo contrato (9765): a aba Pessoal chama a mesma fábrica com
    // `donoId = user.id`; a fábrica vira o par de eqs do campo calculado.
    expect(CONTAS).toMatch(/countExact\(auxiliares, user\.id\)/);
    expect(CONTAS).toMatch(
      /if \(donoId\) \{\s*q = q\.eq\("contato_pessoal", true\)\.eq\("contato_dono_pessoal", donoId\);\s*\} else \{\s*q = q\.eq\("contato_pessoal", false\);\s*\}/,
    );
    expect(CONTAS).toMatch(/pessoal: pessoal\.count \?\? 0/);
    // A passada única (#4325) também recebe o usuário para o RPC decidir dono.
    expect(CONTAS).toMatch(/usuario: user\.id/);
  });

  it("não existe mais lista de ids pessoais nem atalho de conjunto vazio", () => {
    // O antigo `pessoaisVisiveis.length === 0 → Promise.resolve(0)` e o
    // `in ("")` desapareceram: com o campo calculado o dono vai como eq e o
    // próprio banco devolve zero quando não há pessoal. O que tem que continuar
    // ausente é qualquer rastro da lista finita de ids.
    expect(CONTAS).not.toMatch(/idsDeContatosPessoais/);
    expect(CONTAS).not.toMatch(/pessoaisVisiveis/);
    expect(CONTAS).not.toMatch(/contact_id",\s*"in"/);
  });

  it("as outras contagens continuam excluindo pessoal — a régua não vazou", () => {
    // Todo countExact/linhasCom sem dono cai no ramo `else` da fábrica e leva
    // `.eq("contato_pessoal", false)`; o erro da contagem pessoal continua
    // entrando no primeiroErro da rota.
    expect(CONTAS).toMatch(/q = q\.eq\("contato_pessoal", false\)/);
    expect(CONTAS).toMatch(/pessoal\.error/);
  });
});

// ---------------------------------------------------------------------------
// Porta 4 — o link direto
// ---------------------------------------------------------------------------

describe("porta 4: link direto abre para o dono e 404 para o resto", () => {
  async function abrir(actor: { type: string; id: string; role?: string }, id: string) {
    const { client } = banco();
    return getConversationHandler(client, ctxDe(actor), id).catch((e: unknown) => e);
  }

  it("o dono abre a própria conversa pessoal", async () => {
    const conv = await abrir({ type: "user", id: DONO }, "cv-mae");
    expect((conv as { id?: string }).id).toBe("cv-mae");
  });

  it("o admin recebe o MESMO 404 do inexistente (sem revelar que existe)", async () => {
    const err = await abrir({ type: "user", id: ADMIN, role: "admin" }, "cv-mae");
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect((err as ApiError).code).toBe("not_found");
    expect((err as ApiError).message).toBe("Conversa não encontrada.");
  });

  it("o colega também recebe 404", async () => {
    const err = await abrir({ type: "user", id: COLEGA }, "cv-mae");
    expect((err as ApiError).status).toBe(404);
  });

  it("o legado sem dono não abre nem para o admin", async () => {
    const err = await abrir({ type: "user", id: ADMIN, role: "admin" }, "cv-legado");
    expect((err as ApiError).status).toBe(404);
  });

  it("conversa comum segue abrindo para qualquer pessoa", async () => {
    const conv = await abrir({ type: "user", id: COLEGA }, "cv-cliente");
    expect((conv as { id?: string }).id).toBe("cv-cliente");
  });
});

// ---------------------------------------------------------------------------
// O histórico e a migração
// ---------------------------------------------------------------------------

describe("o histórico da conversa acompanha o link direto", () => {
  const HISTORICO = semComentarios(fonte("app", "api", "v1", "messages", "_handler.ts"));

  it("o corte do histórico usa a MESMA régua de dono, não `is_personal` cru", () => {
    // Sem isto a conversa abriria no cabeçalho e a thread viria vazia — pior que
    // o 404, porque parece que as mensagens sumiram.
    expect(HISTORICO).toMatch(/import \{ podeVerPessoal \} from "@\/lib\/inbox\/pessoal"/);
    expect(HISTORICO).toMatch(/select\("is_personal, personal_owner_user_id"\)/);
    expect(HISTORICO).toMatch(/if \(!podeVerPessoal\(ctx\.actor, contatoDaConversa\)\)/);
  });
});

describe("marcar como pessoal", () => {
  it("o dono gravado é sempre uma pessoa: token de integração não vira dono", () => {
    // A rota aceita token desde a #4142; o id do token não é usuário.
    const ROTA = semComentarios(fonte("app", "api", "v1", "contacts", "[id]", "personal", "route.ts"));
    expect(ROTA).toMatch(/const donoNovo = authz\.actor\.type === "user" \? authz\.actor\.id : null;/);
    expect(ROTA).toContain("personal_owner_user_id: donoNovo");
    expect(ROTA).not.toMatch(/personal_owner_user_id: authz\./);
  });
});

describe("a migration existe e o baseline a espelha", () => {
  it("a coluna nasce com dono e sem backfill, e o baseline tem o mesmo bloco", () => {
    const dir = path.join(RAIZ, "supabase", "migrations");
    const arquivo = fs.readdirSync(dir).find((n) => n.endsWith("_pessoal_com_dono.sql"));
    expect(arquivo).toBeTruthy();
    const migracao = fs.readFileSync(path.join(dir, arquivo as string), "utf8");
    expect(migracao).toContain("add column if not exists personal_owner_user_id uuid");
    expect(migracao).toContain("on delete set null");
    expect(migracao).toContain("where (is_personal = true)");
    // Sem UPDATE de preenchimento: o pessoal antigo continua invisível.
    expect(migracao).not.toMatch(/update\s+public\.contacts\s+set\s+personal_owner_user_id/i);

    const baseline = fs.readFileSync(path.join(RAIZ, "supabase", "baseline.sql"), "utf8");
    expect(baseline).toContain("add column if not exists personal_owner_user_id uuid");
    expect(baseline).toContain("idx_contacts_org_personal_dono");
  });
});
