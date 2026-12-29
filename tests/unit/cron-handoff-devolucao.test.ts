import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O CRON DE DEVOLUÇÃO NÃO TEM REGRA PRÓPRIA: ele lê quem venceu e chama a
 * MESMA função do botão da tela. E, como todo cron daqui, só deixa rastro de
 * rodada quando fez alguma coisa.
 *
 * O que se prova, nas duas direções:
 *   - conversa vencida, sessão com agente → `devolverAtendimentoAoAgente` é
 *     chamada com a origem automática e o prazo, e a rodada audita;
 *   - nada vencido → zero chamadas, zero linhas de auditoria;
 *   - sem o segredo → 403 e nenhum acesso ao banco;
 *   - conflito de atribuição: a corrida benigna é ignorada, o erro de banco
 *     que veste o mesmo código de erro NÃO é (ver o par de casos no fim);
 *   - o predicado que escolhe as organizações casa as linhas certas (o último
 *     bloco — era o único elo da cadeia sem prova).
 */

const SEGREDO = "segredo-do-cron";
const ORG = "22222222-2222-4222-8222-222222222222";
const SESSAO = "33333333-3333-4333-8333-333333333333";
const VENCIDA = "44444444-4444-4444-8444-444444444444";
const RECENTE = "55555555-5555-4555-8555-555555555555";

const min = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const devolver = vi.fn();
/** `fn_cota_de_clientes` — quantos clientes a empresa usou, de um limite de 11. */
const cota = vi.fn();
const auditar = vi.fn();
const erroDeLog = vi.fn();
let acessosAoBanco = 0;

interface Banco {
  organizations: Array<{ id: string; settings: unknown }>;
  conversations: Array<Record<string, unknown>>;
  ai_agents: Array<Record<string, unknown>>;
  ai_routers: Array<Record<string, unknown>>;
  /** A vez da fila (#5905): o cursor por organização. Vazio = começa do começo. */
  watchdog_cursors: Array<Record<string, unknown>>;
}
let banco: Banco;

/** Um filtro que o código de produção pediu ao PostgREST, como ele o pediu. */
interface Filtro {
  metodo: "not" | "is" | "in" | "eq" | "gt";
  args: unknown[];
}
let filtrosPorTabela: Record<string, Filtro[]>;

/** SQL NULL — distinto do `null` do JSON, e é justamente aí que `->` e `->>` divergem. */
const SQL_NULL = Symbol("SQL NULL");
const ehSqlNull = (v: unknown): boolean => v === SQL_NULL;

/**
 * As semânticas do PostgREST para `coluna->a->b` e `coluna->a->>b`:
 *   - `->` navega em jsonb e PRESERVA o `null` do JSON (que não é SQL NULL);
 *   - `->>` extrai texto e converte o `null` do JSON em SQL NULL;
 *   - chave ausente, ou navegar dentro de algo que não é objeto, dá SQL NULL.
 */
function navegarJsonb(coluna: string, linha: Record<string, unknown>): unknown {
  const partes = coluna.split(/(->>|->)/);
  let atual: unknown = linha[partes[0] ?? ""];
  if (atual === undefined) return SQL_NULL;
  for (let i = 1; i < partes.length; i += 2) {
    const seta = partes[i];
    const chave = partes[i + 1] ?? "";
    if (atual === null || typeof atual !== "object") return SQL_NULL;
    const proximo = (atual as Record<string, unknown>)[chave];
    if (proximo === undefined) return SQL_NULL;
    if (seta === "->>") {
      // `->>` extrai TEXTO e ENCERRA o caminho. Encadear depois dele
      // (`a->>b->c`) é erro de tipo no Postgres — `operator does not exist:
      // text -> unknown` —, então o PostgREST devolveria erro e a rodada
      // viraria 500, não "algumas linhas a menos". Estourar aqui em vez de
      // seguir avaliando impede este avaliador de inventar uma resposta
      // plausível para uma consulta que nem roda.
      if (i + 2 < partes.length) throw new Error(`caminho jsonb inválido: ${coluna}`);
      return proximo === null
        ? SQL_NULL
        : typeof proximo === "string"
          ? proximo
          : JSON.stringify(proximo);
    }
    atual = proximo;
  }
  return atual;
}

function passa(f: Filtro, linha: Record<string, unknown>): boolean {
  const [coluna, a, b] = f.args as [string, unknown, unknown];
  switch (f.metodo) {
    case "not":
      // Um filtro que este avaliador não modela precisa ESTOURAR, nunca passar
      // batido: um `every` que devolve true para o desconhecido transforma
      // "não medi" em "está certo", e a prova abaixo viraria decoração.
      if (a !== "is" || b !== null) throw new Error(`not(${String(a)}) não modelado`);
      return !ehSqlNull(navegarJsonb(coluna, linha));
    case "is":
      if (a !== null) throw new Error(`is(${String(a)}) não modelado`);
      return ehSqlNull(navegarJsonb(coluna, linha));
    case "eq":
      return navegarJsonb(coluna, linha) === a;
    case "in":
      return (a as unknown[]).includes(navegarJsonb(coluna, linha));
    case "gt":
      // A fila anda por `id`: uuid em formato canônico ordena igual em string.
      return String(navegarJsonb(coluna, linha)) > String(a);
  }
}

function aplicar(
  filtros: readonly Filtro[],
  linhas: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return linhas.filter((linha) => filtros.every((f) => passa(f, linha)));
}

// `vi.mock` é içado acima das constantes: o segredo vai literal aqui e em `SEGREDO`.
vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo-do-cron", INTERNAL_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => auditar(...a) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => erroDeLog(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/escalacao/retomada", () => ({
  devolverAtendimentoAoAgente: (...a: unknown[]) => devolver(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (nome: string, args: unknown) => Promise.resolve(cota(nome, args)),
    from: (tabela: keyof Banco) => {
      acessosAoBanco++;
      const filtros: Filtro[] = [];
      filtrosPorTabela[tabela] = filtros;
      const registrar =
        (metodo: Filtro["metodo"]) =>
        (...args: unknown[]) => {
          filtros.push({ metodo, args });
          return chain;
        };
      // Em `organizations` o dublê APLICA o que o route.ts pediu — é o predicado
      // sob prova. Nas demais tabelas o filtro fino continua sendo no-op de
      // propósito: lá quem escolhe é a regra pura (`selecionarVencidas`), e é ela
      // que os casos de cima vigiam.
      const resolver = () =>
        Promise.resolve({
          data:
            tabela === "organizations"
              ? aplicar(filtros, banco.organizations)
              : tabela === "conversations"
                ? // Aplica os filtros modelados (org, status, is_group); o `.or`
                  // segue no-op — quem corta a faixa é `selecionarVencidas`.
                  aplicar(filtros, banco.conversations)
                : banco[tabela],
          error: null,
        });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        not: registrar("not"),
        in: registrar("in"),
        is: registrar("is"),
        eq: registrar("eq"),
        gt: registrar("gt"),
        or: () => chain,
        // A fila da devolução (#5905): este dublê mostra TODAS as linhas da
        // organização — a ordem e o corte são o assunto do
        // `handoff-devolucao-fila-avanca.test.ts`, que tem dublê com
        // `order`/`limit` de verdade. Aqui a prova é a regra de devolução.
        order: () => chain,
        like: () => chain,
        limit: () => resolver(),
        upsert: () => resolver(),
        then: (res: (v: unknown) => unknown) => resolver().then(res),
      };
      return chain;
    },
  }),
}));

import { GET } from "@/app/api/v1/cron/handoff-devolucao/route";
import { lerPrazoDeDevolucaoMinutos } from "@/lib/escalacao/devolucao-automatica";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO } from "@/lib/lgpd/recusa-registrada";

function chamar(segredo = SEGREDO): Promise<Response> {
  return GET(
    new NextRequest("http://local/api/v1/cron/handoff-devolucao", {
      headers: segredo ? { authorization: `Bearer ${segredo}` } : {},
    }),
  );
}

function conversa(id: string, minutosParada: number): Record<string, unknown> {
  return {
    id,
    organization_id: ORG,
    channel_session_id: SESSAO,
    status: "pending",
    assignee_kind: "user",
    assigned_to_user_id: null,
    assigned_at: null,
    bot_silenced_until: "infinity",
    last_handoff_at: min(minutosParada),
    last_outbound_at: null,
    status_changed_at: min(minutosParada),
    is_group: false,
  };
}

beforeEach(() => {
  devolver.mockReset();
  cota.mockReset();
  auditar.mockReset();
  erroDeLog.mockReset();
  acessosAoBanco = 0;
  filtrosPorTabela = {};
  devolver.mockResolvedValue({ ok: true, conversationId: VENCIDA, jaEstavaComOAgente: false });
  banco = {
    organizations: [{ id: ORG, settings: { routing: { handoff_return_after_minutes: 60 } } }],
    conversations: [conversa(VENCIDA, 61), conversa(RECENTE, 20)],
    ai_agents: [
      {
        organization_id: ORG,
        published_version_id: "v",
        ai_agent_versions: { channel_session_id: SESSAO, status: "published" },
      },
    ],
    ai_routers: [],
    watchdog_cursors: [],
  };
});

describe("GET /api/v1/cron/handoff-devolucao", () => {
  it("sem o segredo: 403, e o banco nem é aberto", async () => {
    const res = await chamar("");
    expect(res.status).toBe(403);
    expect(acessosAoBanco).toBe(0);
    expect(devolver).not.toHaveBeenCalled();
  });

  it("devolve SÓ a vencida, pela função compartilhada, com a origem automática — e audita a rodada", async () => {
    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Record<string, number> };
    expect(corpo.data).toEqual({ organizacoes: 1, examinadas: 2, devolvidas: 1, falhas: 0 });

    expect(devolver).toHaveBeenCalledTimes(1);
    const [deps, input] = devolver.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(deps.organizationId).toBe(ORG);
    expect(deps.actor).toEqual({ type: "webhook_source", id: "cron:handoff-devolucao" });
    expect(input).toEqual({
      conversationId: VENCIDA,
      origem: { automatica: { minutos: 60 } },
      expectedAssignee: null,
      semSinalHumanoDesde: expect.any(String),
    });

    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]?.[0]).toMatchObject({
      action: "conversation.handoff_auto_return_run",
      metadata: { devolvidas: 1 },
    });
  });

  it("I4: grupo de WhatsApp com humano, vencido, NÃO é devolvido ao automático", async () => {
    const GRUPO_VENCIDO = "cccccccc-0000-4000-8000-0000000000a1";
    banco.conversations = [{ ...conversa(GRUPO_VENCIDO, 600), is_group: true }];
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(filtrosPorTabela.conversations).toContainEqual({ metodo: "eq", args: ["is_group", false] });
    expect(devolver).not.toHaveBeenCalled();
    const corpo = (await res.json()) as { data: Record<string, number> };
    expect(corpo.data.examinadas).toBe(0);
  });

  /**
   * A conversa que a COTA do plano parou não volta por prazo enquanto a
   * cota estiver cheia — voltaria para ser parada de novo, com o cliente recebendo o
   * aviso a cada prazo. Com vaga, ou se a leitura falhar, vale o prazo de sempre.
   */
  it.each([
    ["cota cheia: fica com a equipe", { data: [{ limite: 11, usados: 11 }], error: null }, 0],
    ["cota com vaga: volta pelo prazo", { data: [{ limite: 11, usados: 10 }], error: null }, 1],
    ["plano sem cota: volta pelo prazo", { data: [{ limite: null, usados: null }], error: null }, 1],
    ["leitura falhou: volta pelo prazo", { data: null, error: { code: "57014" } }, 1],
  ])("parada pela cota do plano — %s", async (_nome, resposta, devolvidas) => {
    banco.conversations = [{ ...conversa(VENCIDA, 61), last_handoff_reason: "cota_de_clientes" }];
    cota.mockReturnValue(resposta);
    const res = await chamar();
    expect(((await res.json()) as { data: Record<string, number> }).data.devolvidas).toBe(devolvidas);
    expect(cota).toHaveBeenCalledWith("fn_cota_de_clientes", { p_org: ORG });
  });

  it("parada por outro motivo, com a cota cheia: volta pelo prazo, sem consultar a cota", async () => {
    banco.conversations = [{ ...conversa(VENCIDA, 61), last_handoff_reason: "requested_human" }];
    cota.mockReturnValue({ data: [{ limite: 11, usados: 50 }], error: null });
    await chamar();
    expect(devolver).toHaveBeenCalledTimes(1);
    expect(cota).not.toHaveBeenCalled();
  });

  it("nada vencido: nenhuma devolução e nenhuma linha de auditoria", async () => {
    banco.conversations = [conversa(RECENTE, 20)];
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(devolver).not.toHaveBeenCalled();
    expect(auditar).not.toHaveBeenCalled();
  });

  /**
   * PRAZO LIVRE ACIMA DE 24 HORAS (#3313, item 3) — o fim da cadeia.
   *
   * A cadeia inteira do cron tem de aceitar o prazo que a tela salva: o
   * predicado jsonb escolhe a organização, `lerPrazoDeDevolucaoMinutos` a aceita
   * e `avaliarDevolucao` devolve a conversa parada há mais que o prazo. Um teto
   * de 24 h em QUALQUER elo apaga a organização da varredura sem log e sem
   * auditoria, com a rodada respondendo `organizacoes: 0` — falha que não parece
   * falha. 5.000 minutos são três dias e meio; a conversa parada há 5 dias é o
   * caso medido pela agência que abriu a issue.
   *
   * ─── SABOTAGEM ────────────────────────────────────────────────────────────
   *   - voltar o teto de 24 h no leitor: `organizacoes` cai para 0, `devolvidas`
   *     para 0 e a rodada nem audita — os três expects abaixo acusam.
   */
  it("prazo de 5.000 minutos (mais de três dias): a conversa parada há 5 dias é devolvida", async () => {
    banco.organizations = [{ id: ORG, settings: { routing: { handoff_return_after_minutes: 5000 } } }];
    banco.conversations = [conversa(VENCIDA, 5 * 24 * 60)];

    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Record<string, number> };
    expect(corpo.data).toMatchObject({ organizacoes: 1, devolvidas: 1, falhas: 0 });

    expect(devolver).toHaveBeenCalledTimes(1);
    expect(devolver.mock.calls[0]?.[1]).toEqual({
      conversationId: VENCIDA,
      origem: { automatica: { minutos: 5000 } },
      expectedAssignee: null,
      semSinalHumanoDesde: expect.any(String),
    });
    expect(auditar).toHaveBeenCalledTimes(1);
  });

  it("organização sem o prazo: nem lê as conversas (IA-06 de sempre)", async () => {
    banco.organizations = [{ id: ORG, settings: { routing: {} } }];
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: Record<string, number> }).data.organizacoes).toBe(0);
    expect(devolver).not.toHaveBeenCalled();
    expect(auditar).not.toHaveBeenCalled();
  });

  it("sessão sem agente publicado nem roteador: a vencida fica com a pessoa", async () => {
    banco.ai_agents = [];
    await chamar();
    expect(devolver).not.toHaveBeenCalled();
  });

  /**
   * O PAR ABAIXO É UM SÓ ASSUNTO: `assignment_conflict` sai de quatro pontos de
   * `devolverAtendimentoAoAgente` e só um deles é corrida. Classificar pelo
   * `erro` sozinho junta os quatro — e o pior deles (o erro ao limpar
   * `force_human`, que deixa a conversa fora da fila humana com a IA já dona e
   * muda) saía com `falhas: 0`, sem auditoria e sem uma linha de log.
   *
   * O discriminador é o `detalhe`, e quem o produz é `retomada.ts`; que a
   * corrida volte SEM ele e os erros de banco COM ele está preso em
   * `tests/unit/escalacao-retomada.test.ts`. Estes dois casos provam o outro
   * lado do contrato: que o cron o LÊ.
   */
  it("corrida pura (conflito sem detalhe) não é falha: a pessoa assumiu e ganhou", async () => {
    devolver.mockResolvedValue({ ok: false, erro: "assignment_conflict" });
    const corpo = (await (await chamar()).json()) as { data: Record<string, number> };
    expect(corpo.data).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(auditar).not.toHaveBeenCalled();
    expect(erroDeLog).not.toHaveBeenCalled();
  });

  it("conflito COM detalhe é defeito de banco, não corrida: conta como falha, loga e audita", async () => {
    devolver.mockResolvedValue({
      ok: false,
      erro: "assignment_conflict",
      detalhe: "deadlock detected",
    });
    const corpo = (await (await chamar()).json()) as { data: Record<string, number> };
    expect(corpo.data).toMatchObject({ devolvidas: 0, falhas: 1 });
    // A rodada com efeito (ainda que só de falha) tem de deixar rastro: sem esta
    // linha o defeito é indistinguível de uma varredura vazia.
    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]?.[0]).toMatchObject({
      action: "conversation.handoff_auto_return_run",
      metadata: { falhas: 1 },
    });
    expect(erroDeLog).toHaveBeenCalledTimes(1);
    expect(erroDeLog.mock.calls[0]?.[1]).toMatchObject({
      conversation_id: VENCIDA,
      erro: "assignment_conflict",
      detalhe: "deadlock detected",
    });
  });

  /**
   * A CONVERSA MUDA DE DONO ENTRE A VARREDURA E A ESCRITA.
   *
   * O cron decide sobre a leitura da varredura; um atendente que assume a
   * conversa segundos depois tem de ganhar. Quem confere é
   * `devolverAtendimentoAoAgente`, sob o lock da linha, e só confere o que o
   * cron mandar: o dublê abaixo cumpre o contrato da função (precondição de
   * dono → `assignment_conflict` sem detalhe), e o que se prova aqui é que o
   * cron a manda, com o dono que leu, e o corte do prazo.
   *
   * ─── SABOTAGEM ────────────────────────────────────────────────────────────
   *   - tirar `expectedAssignee` da chamada: o dublê devolve, `devolvidas` vira 1
   *     e a rodada audita.
   */
  it("atendente assumiu depois da varredura: a conversa NÃO volta à IA, e a rodada não é falha", async () => {
    const LIDO = "77777777-7777-4777-8777-777777777777";
    const QUEM_ASSUMIU = "88888888-8888-4888-8888-888888888888";
    banco.conversations = [{ ...conversa(VENCIDA, 61), assigned_to_user_id: LIDO }];
    const donoAgora = QUEM_ASSUMIU;
    devolver.mockImplementation(async (_deps: unknown, input: { expectedAssignee?: string | null }) =>
      input.expectedAssignee !== undefined && input.expectedAssignee !== donoAgora
        ? { ok: false, erro: "assignment_conflict" }
        : { ok: true, conversationId: VENCIDA, jaEstavaComOAgente: false },
    );

    const antes = Date.now();
    const corpo = (await (await chamar()).json()) as { data: Record<string, number> };

    expect(devolver).toHaveBeenCalledTimes(1);
    const input = devolver.mock.calls[0]?.[1] as { expectedAssignee?: unknown; semSinalHumanoDesde?: string };
    expect(input.expectedAssignee).toBe(LIDO);
    // O corte é "agora − prazo": sinal humano depois dele desfaz a devolução.
    const corte = new Date(input.semSinalHumanoDesde ?? "").getTime();
    expect(Math.abs(corte - (antes - 60 * 60_000))).toBeLessThan(5_000);
    expect(corpo.data).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(auditar).not.toHaveBeenCalled();
    expect(erroDeLog).not.toHaveBeenCalled();
  });

  // #2379: o contato "sempre atendimento humano" recusa a devolução a cada tick,
  // de propósito. Contá-lo como falha faria o cron reclamar para sempre de um
  // estado que a operação pediu.
  it("titular que recusou o atendimento por IA é recusa esperada: não é falha, não loga erro, não audita", async () => {
    devolver.mockResolvedValue({ ok: false, erro: RECUSA_DO_ATENDIMENTO_AUTOMATIZADO });
    const corpo = (await (await chamar()).json()) as { data: Record<string, number> };
    expect(devolver).toHaveBeenCalledTimes(1);
    expect(corpo.data).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(auditar).not.toHaveBeenCalled();
    expect(erroDeLog).not.toHaveBeenCalled();
  });

  it("contato 'sempre atendimento humano' é recusa esperada: não é falha, não loga erro, não audita", async () => {
    devolver.mockResolvedValue({ ok: false, erro: "contato_sempre_humano" });
    const corpo = (await (await chamar()).json()) as { data: Record<string, number> };
    expect(devolver).toHaveBeenCalledTimes(1);
    expect(corpo.data).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(auditar).not.toHaveBeenCalled();
    expect(erroDeLog).not.toHaveBeenCalled();
  });
});

/**
 * O ELO QUE NENHUM CASO ACIMA EXERCIA.
 *
 * `prazosPorOrganizacao` reduz as organizações NO BANCO com
 * `.not("settings->routing->handoff_return_after_minutes", "is", null)` e depois
 * confere o valor de novo em memória (`lerPrazoDeDevolucaoMinutos`). O predicado
 * é, portanto, só um redutor — e a única coisa que ele não pode fazer é cortar
 * uma linha que o leitor aceitaria: aí a organização some da varredura, o prazo
 * que alguém ligou na tela nunca dispara, e ninguém fica sabendo, porque a
 * rodada responde 200 com `organizacoes: 0` e não audita (varredura vazia não é
 * mutação). Falha em silêncio, que é a pior.
 *
 * A régua sai do `route.ts`: o dublê CAPTURA o predicado que o código de
 * produção aplicou e este bloco o avalia contra formas conhecidas de `settings`.
 * Nada aqui repete a string do filtro — se ela mudar, é a avaliação que muda.
 */
describe("o predicado que escolhe as organizações", () => {
  let filtroDasOrganizacoes: Filtro[];

  beforeEach(async () => {
    await chamar();
    filtroDasOrganizacoes = filtrosPorTabela.organizations ?? [];
  });

  const sobrevive = (settings: unknown): boolean =>
    aplicar(filtroDasOrganizacoes, [{ id: ORG, settings }]).length === 1;

  const ACEITAS_PELO_LEITOR: Array<{ nome: string; settings: unknown }> = [
    { nome: "prazo no piso da faixa", settings: { routing: { handoff_return_after_minutes: 5 } } },
    { nome: "prazo no meio da faixa", settings: { routing: { handoff_return_after_minutes: 60 } } },
    { nome: "prazo valendo 24 horas", settings: { routing: { handoff_return_after_minutes: 1440 } } },
    {
      // #3313: o teto de 24 h saiu do prazo de devolução — o predicado do banco
      // NÃO PODE cortar a organização que escolheu dias. Este caso é o que
      // prende o outro lado do conserto: o leitor aceita (`lerPrazo...` abaixo)
      // e o predicado entrega a linha.
      nome: "prazo livre, acima das 24 horas do teto antigo",
      settings: { routing: { handoff_return_after_minutes: 5000 } },
    },
    {
      nome: "prazo no teto novo, 30 dias",
      settings: { routing: { handoff_return_after_minutes: 30 * 24 * 60 } },
    },
    {
      nome: "prazo ao lado de outras chaves de routing",
      settings: { routing: { handoff_return_after_minutes: 30, modo: "round_robin" }, branding: {} },
    },
  ];

  it("controle positivo: o predicado existe e de fato CORTA linha", () => {
    // Sem isto a prova seguinte seria vazia — um dublê que não aplicasse filtro
    // nenhum a passaria inteira, e é exatamente essa a cegueira que este bloco
    // veio consertar.
    expect(filtroDasOrganizacoes.length).toBeGreaterThan(0);
    expect(sobrevive({ routing: {} })).toBe(false);
    expect(sobrevive({})).toBe(false);
    expect(sobrevive(null)).toBe(false);
  });

  it.each(ACEITAS_PELO_LEITOR)(
    "não corta a linha boa: $nome",
    ({ settings }: { settings: unknown }) => {
      // A premissa do caso: o leitor em memória aceitaria esta organização.
      expect(lerPrazoDeDevolucaoMinutos(settings)).not.toBeNull();
      // Logo o predicado do banco tem de entregá-la. Inverter `not`/`is`, errar
      // o caminho jsonb ou encadear `->>` no meio derruba esta linha.
      expect(sobrevive(settings)).toBe(true);
    },
  );

  it("o prazo gravado como null explícito chega ao leitor (é `->`, não `->>`)", () => {
    const settings = { routing: { handoff_return_after_minutes: null } };
    // Com `->` o `null` do JSON não é SQL NULL, então a linha passa pelo banco e
    // é o leitor quem a descarta. Com `->>` ela sairia já no PostgREST. As duas
    // rotas dão o MESMO desfecho de produto (esta org não tem prazo dos dois
    // jeitos) — esta asserção existe para que trocar o operador seja decisão
    // registrada, não deriva silenciosa.
    expect(sobrevive(settings)).toBe(true);
    expect(lerPrazoDeDevolucaoMinutos(settings)).toBeNull();
  });

  it("a divisão de trabalho é essa: o banco corta a ausência, a memória corta a faixa", () => {
    // Fora da faixa o predicado NÃO corta (o valor existe) — quem corta é
    // `lerPrazoDeDevolucaoMinutos`. Registrar isso impede que alguém "conserte"
    // o filtro tentando checar faixa em jsonb, que é onde ele passaria a cortar
    // linha boa por engano.
    const curto = { routing: { handoff_return_after_minutes: 2 } };
    expect(sobrevive(curto)).toBe(true);
    expect(lerPrazoDeDevolucaoMinutos(curto)).toBeNull();
  });
});
