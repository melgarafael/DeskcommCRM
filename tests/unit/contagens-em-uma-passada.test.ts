// @vitest-environment node
/**
 * #4325, causa 1 — as seis contagens do Inbox numa passada só.
 *
 * ─── O que este arquivo mede ─────────────────────────────────────────────────
 * A rota `GET /api/v1/conversations/counts` fazia SEIS leituras de
 * `conversations` por requisição (fila, automático, minhas, todas, fechadas,
 * arquivadas), cada uma varrendo o conjunto que casava — e a rota roda a cada 30
 * s, em toda tela, para toda pessoa logada. Depois da migration 9672 ela faz UMA
 * chamada a `fn_inbox_contagens` e mais nenhuma leitura de `conversations`.
 *
 * ─── O que ele NÃO mede ──────────────────────────────────────────────────────
 * Se o SQL devolve os MESMOS números. Isso é do banco, não do dublê:
 * `tests/invariants/contagens-em-uma-passada.test.ts` compara, no Postgres de
 * verdade e sob `set role authenticated`, a função contra as consultas antigas
 * escritas por extenso. Aqui se mede o CONTRATO da rota: quantas leituras ela
 * dispara, o que manda de parâmetro e o JSON que devolve.
 *
 * A contagem de chamadas é feita no cliente do Supabase: cada `from(...)` é uma
 * ida ao PostgREST e cada `rpc(...)` é uma execução de função no banco.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORG = "e3954000-0000-4000-8000-000000000001";
const USUARIO = "e3954000-1111-4000-8000-000000000001";
const SETOR_A = "e3954000-3333-4000-8000-000000000001";
const SETOR_B = "e3954000-3333-4000-8000-000000000002";
const SESSAO = "e3954000-2222-4000-8000-000000000001";
const PARTICIPADA = "e3954000-6666-4000-8000-000000000001";

/** Cada `from(...)`: uma ida ao PostgREST. */
const consultas: string[] = [];
/** Cada `rpc(...)`: uma execução de função no banco. */
const chamadasRpc: Array<{ nome: string; argumentos: Record<string, unknown> }> = [];

/**
 * O placar que a função devolve — números distintos de propósito, para o caso
 * conseguir distinguir "o campo certo chegou no lugar certo" de "tudo zero".
 */
const PLACAR = {
  fila: 3,
  automatico: 1,
  mine: 2,
  all: 11,
  closed: 99,
  closed_truncada: true,
  archived: 4,
  archived_truncada: false,
  pessoal: 1,
  por_fila: { [SETOR_A]: 2, [SETOR_B]: 1 },
};

const estado = { resposta: PLACAR as unknown, erro: null as { message: string } | null };

/** A resposta que o dublê dá a cada tabela auxiliar. */
function dadosDaTabela(tabela: string) {
  if (tabela === "channel_sessions") return [{ id: SESSAO }];
  if (tabela === "attendant_sectors") return [{ id: SETOR_A }, { id: SETOR_B }];
  if (tabela === "conversation_participants") return [{ conversation_id: PARTICIPADA }];
  return [];
}

/** A cadeia do `supabase-js`: todo filtro devolve a própria consulta. */
function cadeiaDeConsulta(tabela: string) {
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
  elo.maybeSingle = () => Promise.resolve({ data: null, error: null, count: 0 });
  elo.single = () => Promise.resolve({ data: null, error: null, count: 0 });
  elo.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
    Promise.resolve({ data: dadosDaTabela(tabela), error: null, count: 0 }).then(ok, falha);
  return elo;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => {
      consultas.push(tabela);
      return cadeiaDeConsulta(tabela);
    },
    rpc: async (nome: string, argumentos: Record<string, unknown>) => {
      chamadasRpc.push({ nome, argumentos });
      return { data: estado.resposta, error: estado.erro };
    },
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
import { FUNCAO_DAS_CONTAGENS } from "@/lib/inbox/contagens-em-uma-passada";
import { comandosDaFila } from "@/lib/inbox/comando-da-conversa";

function requisicao(query = "") {
  return new NextRequest(`https://crm.exemplo/api/v1/conversations/counts${query}`);
}

async function corpo(query = ""): Promise<Record<string, unknown>> {
  const resposta = await GET(requisicao(query));
  expect(resposta.status, "a rota respondeu erro").toBe(200);
  const json = (await resposta.json()) as { data: Record<string, unknown> };
  return json.data;
}

function zerar() {
  consultas.length = 0;
  chamadasRpc.length = 0;
  estado.resposta = PLACAR;
  estado.erro = null;
}

/**
 * ⭐ UMA LEITURA SÓ — o defeito que a fatia veio consertar.
 *
 * Sem este caso, a rota volta a fazer seis `count: 'exact'` e nada avisa: os
 * números seriam os mesmos, a tela não mudaria, e o custo por pessoa a cada 30 s
 * voltaria em silêncio.
 */
describe("as seis abas custam UMA leitura (#4325, causa 1)", () => {
  it("nenhuma leitura de `conversations` — uma chamada à função", async () => {
    zerar();
    await corpo();

    const leiturasDeConversas = consultas.filter((t) => t === "conversations");
    expect(
      leiturasDeConversas.length,
      `a rota leu \`conversations\` ${leiturasDeConversas.length} vez(es); as seis abas têm de sair de uma passada só`,
    ).toBe(0);

    expect(chamadasRpc.length, "a passada única não foi chamada").toBe(1);
    expect(chamadasRpc[0]?.nome).toBe(FUNCAO_DAS_CONTAGENS);
  });

  it("as auxiliares continuam sendo lidas UMA vez cada", async () => {
    zerar();
    await corpo();

    // As duas leituras de `contacts` (listas de ids pessoais) sumiram com a
    // migration 9765: o corte de pessoal vai no RPC via campo calculado.
    expect(consultas).toEqual([
      "channel_sessions",
      "ai_agents",
      "conversation_participants",
      "attendant_sectors",
    ]);
  });

  it("o JSON é o MESMO de antes — mesmas chaves, mesmos valores", async () => {
    zerar();
    const dados = await corpo();

    // Byte a byte o contrato do caminho antigo: os seis números, o nome velho de
    // `fila` (`unassigned`), o teto das pastas e o mapa por fila.
    expect(dados).toEqual({
      fila: 3,
      automatico: 1,
      unassigned: 3,
      mine: 2,
      all: 11,
      closed: 99,
      archived: 4,
      truncadas: ["closed"],
      pessoal: 1,
      por_fila: { [SETOR_A]: 2, [SETOR_B]: 1 },
    });
    expect(Object.keys(dados).sort()).toEqual(
      ["all", "archived", "automatico", "closed", "fila", "mine", "pessoal", "por_fila", "truncadas", "unassigned"].sort(),
    );
  });

  it("`unassigned` continua sendo o MESMO número da fila", async () => {
    zerar();
    const dados = await corpo();
    expect(dados.unassigned).toBe(dados.fila);
  });

  it("as duas pastas no teto saem as duas em `truncadas`", async () => {
    zerar();
    estado.resposta = { ...PLACAR, closed_truncada: true, archived_truncada: true };
    const dados = await corpo();
    expect(dados.truncadas).toEqual(["closed", "archived"]);
    expect(dados.closed).toBe(99);
  });

  it("pasta vazia diz ZERO, não \"1\" (#4451)", async () => {
    zerar();
    estado.resposta = { ...PLACAR, closed: 0, closed_truncada: false, archived: 0 };
    const dados = await corpo();
    expect(dados.closed).toBe(0);
    expect(dados.truncadas).toEqual([]);
  });
});

/**
 * ⭐ AS RÉGUAS VIAJAM COMO PARÂMETRO.
 *
 * O que é canal desativado, o pré-filtro do comando e os escopos de atendente
 * continua decidido pela rota e aplicado pela função. O corte de pessoal foi
 * movido para o banco (migration 9765): a função decide via campos calculados
 * a partir de `p_usuario`, sem listas `p_pessoais`/`p_pessoais_visiveis`. Se um
 * parâmetro deixar de ser mandado, o número muda sem nenhum outro sintoma.
 */
describe("a passada leva as réguas do TypeScript", () => {
  it("os argumentos são os da rota, um por um", async () => {
    zerar();
    await corpo();

    const argumentos = chamadasRpc[0]?.argumentos ?? {};
    expect(argumentos.p_org).toBe(ORG);
    expect(argumentos.p_usuario).toBe(USUARIO);
    expect(argumentos.p_so_nao_lidas).toBe(false);
    // 9765: as listas de ids pessoais deixaram de viajar; o RPC decide o
    // pessoal/dono pelos campos calculados a partir de `p_usuario`.
    expect(argumentos).not.toHaveProperty("p_pessoais");
    expect(argumentos).not.toHaveProperty("p_pessoais_visiveis");
    expect(argumentos.p_desativados).toEqual([SESSAO]);
    expect(argumentos.p_participadas).toEqual([PARTICIPADA]);
    expect(argumentos.p_setores).toEqual([SETOR_A, SETOR_B]);
    expect(argumentos.p_teto).toBe(100);
    // A lista de encerrados tem de trazer `resolved` — a cópia frouxa
    // (`CONVERSATION_TERMINAL_STATUSES`, sem `resolved`) poria conversa
    // resolvida na Fila.
    expect(argumentos.p_encerrados).toContain("resolved");
    expect(argumentos.p_terminais).toEqual(["closed", "archived"]);
  });

  it("o pré-filtro e os comandos saem da MESMA régua da lista", async () => {
    zerar();
    await corpo();
    const argumentos = chamadasRpc[0]?.argumentos ?? {};
    // `comandosDaFila(false)` = só `aguardando`, que está no conjunto do
    // pré-filtro: o booleano é consequência, não um `true` escrito à mão.
    expect(argumentos.p_comandos).toEqual(comandosDaFila(false));
    expect(argumentos.p_prefiltro).toBe(true);
  });

  it("os filtros da URL viram parâmetro, não outra consulta", async () => {
    zerar();
    await corpo(`?channel_session_id=${SESSAO}&sector_id=${SETOR_A}&unread=true`);
    const argumentos = chamadasRpc[0]?.argumentos ?? {};
    expect(argumentos.p_canal).toBe(SESSAO);
    expect(argumentos.p_setor).toBe(SETOR_A);
    expect(argumentos.p_so_nao_lidas).toBe(true);
    expect(consultas).not.toContain("conversations");
  });

  it("atendente escolhido vira `p_atendente`", async () => {
    zerar();
    const outro = "e3954000-1111-4000-8000-000000000009";
    await corpo(`?assigned_to=${outro}`);
    expect(chamadasRpc[0]?.argumentos.p_atendente).toBe(outro);
  });
});

/**
 * ⭐ A EXCEÇÃO DECLARADA: com ETIQUETA escolhida, o caminho antigo.
 *
 * `aplicarMarcadores` monta um `or=` sobre duas caixas (`conversations.tags` e o
 * campo calculado `tags_do_contato`). Reescrever aquela árvore em SQL criaria a
 * segunda régua do marcador — e a segunda régua sempre diverge. O custo extra
 * fica só em quem escolheu etiqueta.
 */
describe("com etiqueta escolhida, o caminho antigo continua", () => {
  it("`?tag=` não chama a função e conta pelo PostgREST", async () => {
    zerar();
    const dados = await corpo("?tag=urgente");

    expect(chamadasRpc.length, "a passada única não sabe aplicar o marcador").toBe(0);
    expect(consultas.filter((t) => t === "conversations").length).toBeGreaterThan(0);
    // O contrato da resposta não muda por causa do caminho.
    expect(Object.keys(dados).sort()).toEqual(
      ["all", "archived", "automatico", "closed", "fila", "mine", "pessoal", "por_fila", "truncadas", "unassigned"].sort(),
    );
  });
});

/** O crachá da Fila (#4326) não muda de custo: ele nem chega na passada única. */
describe("`?somente=fila` continua com três consultas", () => {
  it("responde fila e unassigned sem chamar a função", async () => {
    zerar();
    const resposta = await GET(requisicao("?somente=fila"));
    expect(resposta.status).toBe(200);
    const json = (await resposta.json()) as { data: Record<string, unknown> };
    expect(json.data).toEqual({ fila: 0, unassigned: 0 });
    // A consulta de ids pessoais em `contacts` saiu com a 9765.
    expect(consultas).toEqual(["channel_sessions", "ai_agents", "conversations"]);
    expect(chamadasRpc.length).toBe(0);
  });
});

/**
 * ⭐ FALHA FECHA, NÃO ZERA.
 *
 * Badge zerado é indistinguível de "não há trabalho aqui": manda o atendente não
 * procurar o que existe. Erro de banco e resposta fora do contrato viram 500 com
 * a mensagem, como já acontecia com o `firstErr` das seis consultas.
 */
describe("resposta ruim vira 500, nunca contagem inventada", () => {
  it("erro da função", async () => {
    zerar();
    estado.erro = { message: "permission denied for function fn_inbox_contagens" };
    const resposta = await GET(requisicao(""));
    expect(resposta.status).toBe(500);
  });

  it("resposta sem os seis números", async () => {
    for (const ruim of [{}, [], null, { fila: 1 }]) {
      zerar();
      estado.resposta = ruim;
      const resposta = await GET(requisicao(""));
      expect(resposta.status, `resposta ${JSON.stringify(ruim)} devia fechar a rota`).toBe(500);
    }
  });
});
