// @vitest-environment node
/**
 * #4326, item 2 — a leitura que a casca pede a cada 30 s não faz carga fixa.
 *
 * O contador da Fila (Sidebar e BarraInferior) mostra UM número e chama a rota
 * inteira de contagens, que responde as outras cinco contagens, as duas pastas de
 * histórico e o mapa por setor na mesma requisição. É a leitura autenticada que o
 * portão do proxy (`getUser`) libera em toda tela, para toda pessoa logada, a
 * cada 30 s — o caso que a issue chama de mais caro da casca.
 *
 * O que este arquivo mede é o NÚMERO DE CONSULTAS que a rota dispara por
 * requisição, contado no cliente do Supabase (cada `from(...)` é uma ida ao
 * PostgREST), com o mesmo dublê que responde a todas elas:
 *
 *   modo `?somente=fila` (o do crachá)   3 consultas
 *   modo completo (a tela do Inbox)      4 leituras + 1 chamada da função
 *
 * O completo deixou de ser doze em #4325 (causa 1): as SEIS contagens de
 * `conversations` viraram uma chamada a `fn_inbox_contagens`. O #6473 removeu as
 * duas leituras prévias de ids de contatos pessoais (`contacts`): o corte e o
 * dono da aba Pessoal passaram a ser os campos calculados `contato_pessoal` /
 * `contato_dono_pessoal` (migration 9765) dentro da própria query/RPC, sem lista
 * de ids. Restam como auxiliares os canais desativados, `ai_agents`, filas e
 * convites de conversa.
 *
 * O segundo modo é o CONTROLE: a rota não pode ficar pobre para quem precisa das
 * abas todas. Se alguém "consertar" o primeiro apagando contagens de que a tela
 * do Inbox depende, o caso de controle reprova.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { QueryClient } from "@tanstack/react-query";

const ORG = "f9357000-0000-4000-8000-000000000001";
const USUARIO = "f9357000-1111-4000-8000-000000000001";

/** As consultas que a rota disparou, na ordem — uma por `from(...)`. */
const consultas: string[] = [];

/** A resposta do dublê: nenhuma linha, nenhum erro, contagem zero. */
function respostaVazia() {
  return { data: [], error: null, count: 0 };
}

/** O que a passada única devolve (#4325, causa 1): o contrato, zerado. */
const PLACAR_DE_ZEROS = {
  fila: 0,
  automatico: 0,
  mine: 0,
  all: 0,
  closed: 0,
  closed_truncada: false,
  archived: 0,
  archived_truncada: false,
  pessoal: 0,
  por_fila: {},
};

/**
 * A cadeia do `supabase-js`: todo filtro devolve a própria consulta e `await`
 * resolve na resposta vazia. `.filter` existe porque a leitura dos canais
 * desativados usa `metadata->>disabled`.
 */
function cadeiaDeConsulta() {
  const elo: Record<string, unknown> = {};
  for (const metodo of [
    "select",
    "eq",
    "neq",
    "in",
    "is",
    "not",
    "gt",
    "gte",
    "lt",
    "or",
    "order",
    "limit",
    "filter",
  ]) {
    elo[metodo] = () => elo;
  }
  elo.maybeSingle = () => Promise.resolve(respostaVazia());
  elo.single = () => Promise.resolve(respostaVazia());
  elo.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
    Promise.resolve(respostaVazia()).then(ok, falha);
  return elo;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => {
      consultas.push(tabela);
      return cadeiaDeConsulta();
    },
    rpc: async () => ({ data: PLACAR_DE_ZEROS, error: null }),
    // O `getUser()` da rota é a identidade da requisição: vai ao GoTrue, não ao
    // PostgREST, e por isso não entra na contagem de consultas.
    auth: { getUser: async () => ({ data: { user: { id: USUARIO } }, error: null }) },
  }),
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: USUARIO, idioma: "pt-BR" }),
}));

vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: async () => ({ ok: true, org: { orgId: ORG } }),
}));

import { GET } from "@/app/api/v1/conversations/counts/route";
import { chaveDaContagem } from "@/hooks/inbox/useConversationCounts";

function requisicao(query: string) {
  return new NextRequest(`https://crm.exemplo/api/v1/conversations/counts${query}`);
}

describe("o crachá da Fila não paga as outras contagens (#4326, item 2)", () => {
  it("`?somente=nao_lidas` conta as minhas sem a passada das abas", async () => {
    consultas.length = 0;
    const resposta = await GET(requisicao("?somente=nao_lidas"));
    const corpo = (await resposta.json()) as { data: Record<string, unknown> };

    expect(Object.keys(corpo.data)).toEqual(["minhas_nao_lidas"]);
    expect(consultas).toEqual(["channel_sessions", "conversations"]);
  });

  it("`?somente=fila` responde a Fila com TRÊS consultas, e só elas", async () => {
    consultas.length = 0;
    const resposta = await GET(requisicao("?somente=fila"));
    expect(resposta.status).toBe(200);
    const corpo = (await resposta.json()) as { data: Record<string, unknown> };

    expect(corpo.data.fila).toBe(0);
    expect(
      consultas.length,
      `a casca pediu só a Fila e a rota disparou ${consultas.length} consultas ` +
        `(${consultas.join(", ")}) — as outras cinco contagens, as duas pastas de ` +
        `histórico e o mapa por setor vêm de graça para um número só`,
    ).toBe(3);
    // As auxiliares da régua da Fila + a contagem dela. Sem a pré-leitura de
    // ids pessoais (#6473): o corte vai no campo calculado da própria query.
    expect(consultas).toEqual(["channel_sessions", "ai_agents", "conversations"]);
  });

  it("o modo completo continua respondendo as abas todas — CONTROLE", async () => {
    consultas.length = 0;
    const resposta = await GET(requisicao(""));
    expect(resposta.status).toBe(200);
    const corpo = (await resposta.json()) as { data: Record<string, unknown> };

    // A tela do Inbox precisa de todas: as seis abas numa passada só, as
    // auxiliares e o mapa por fila. Se o modo leve virar o único, este caso
    // reprova. O modo leve (`somente=fila`) dispara 3 leituras; o completo tem
    // estritamente mais (as auxiliares de setor/participação).
    expect(consultas.length).toBeGreaterThan(3);
    // #4325, causa 1: nenhuma das seis abas lê `conversations` — elas saem da
    // função. O modo completo continua sendo o CONTROLE das auxiliares.
    expect(consultas.filter((t) => t === "conversations")).toEqual([]);
    expect(corpo.data).toHaveProperty("all");
    expect(corpo.data).toHaveProperty("mine");
    expect(corpo.data).toHaveProperty("closed");
  });
});

describe("o crachá continua caindo quando a pessoa lê (#4326, item 2)", () => {
  it("a chave do modo leve está na família `conversation-counts`", () => {
    const qc = new QueryClient();
    const leve = chaveDaContagem(ORG, "", true);
    const completa = chaveDaContagem(ORG, "", false);

    // Entradas separadas: o recorte é outro, e uma resposta não pode servir de
    // cache para a outra.
    expect(leve).not.toEqual(completa);

    // Mas da MESMA família: as sete invalidações do inbox usam
    // `queryKey: ["conversation-counts"]` e o casamento é por prefixo. Com o
    // discriminador no primeiro elemento, o crachá ficaria com o número velho
    // até o tique seguinte depois de ler uma conversa.
    qc.setQueryData(leve, { fila: 3 });
    qc.setQueryData(completa, { fila: 3, mine: 0, all: 3 });
    void qc.invalidateQueries({ queryKey: ["conversation-counts"] });

    expect(qc.getQueryState(leve)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(completa)?.isInvalidated).toBe(true);
  });
});
