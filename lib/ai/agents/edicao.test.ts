/**
 * A EDIÇÃO E A PUBLICAÇÃO QUE NÃO CONCLUÍRAM POR MOTIVO INTERNO REGISTRAM A CAUSA.
 *
 * `salvarRascunhoDaVersao`, `publicarVersao` e `reverterParaVersao` devolvem
 * `internal_error` sem mensagem quando a leitura ou a gravação não conclui fora
 * das recusas de regra. Quem recebe esse código procura a causa no log, pelo
 * `request_id` do pedido: ela tem de estar lá. E a leitura que não respondeu
 * não se confunde com "versão não encontrada", "assistente não encontrado",
 * "sem rascunho em aberto" nem "nenhuma versão até aqui".
 *
 *     pnpm vitest run lib/ai/agents/edicao.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const logSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logger: { error: logSpy, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

// O escopo (funis, materiais, provedor) não é o assunto daqui: sempre vale.
vi.mock("@/lib/ai/agents/escopo", () => ({
  validarEscopoDaVersao: vi.fn(async () => ({ ok: true })),
  codigoDoEscopo: () => "escopo_invalido",
  mensagemDoEscopo: () => "Escopo inválido.",
}));

// O aviso de rascunho salvo por aplicativo tem teste próprio
// (`tests/unit/aviso-de-rascunho-por-aplicativo.test.ts`); aqui se confere que
// salvar o chama com QUEM salvou.
const avisoSpy = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/lib/ai/agents/aviso-de-rascunho-por-aplicativo", () => ({ avisaRascunhoPorAplicativo: avisoSpy }));

const { publicarVersao, reverterParaVersao, salvarRascunhoDaVersao } = await import("./edicao");
const { impressaoDaVersao } = await import("./impressao-da-versao");
const { publishAgentVersion } = await import("./publish");

const ORG = "11111111-1111-4111-8111-111111111111";
const AGENTE = "a1a1a1a1-0000-4000-8000-000000000001";
const VERSAO = "b2b2b2b2-0000-4000-8000-000000000002";
const NOVA = "c3c3c3c3-0000-4000-8000-000000000003";
const DETALHE = "detalhe-sentinela do teste 6d0c, linha 12";

type Resposta = { data: unknown; error: unknown };
const semErro = (data: unknown): Resposta => ({ data, error: null });
const FALHOU: Resposta = { data: null, error: { message: DETALHE, code: "57014" } };

const LINHA_DO_AGENTE = {
  id: AGENTE,
  kind: "mcp_agent",
  archived_at: null,
  name: "Recepção",
  description: null,
  priority: 1,
  published_version_id: null,
};
const LINHA_DA_VERSAO = {
  id: VERSAO,
  agent_id: AGENTE,
  version_number: 1,
  status: "draft",
  tool_ids: [],
  provider: "anthropic",
  credential_id: "cred-1",
  handoff_legal_enabled: false,
};

/**
 * Banco programável. `agente` é o que a leitura do assistente responde;
 * `leituraDaVersao`, o que cada leitura de UMA versão responde, em ordem (a
 * última resposta vale para as seguintes), e a leitura do maior número de
 * versão entra na mesma ordem; `versoes`, a lista de versões do agente, e
 * `listaDeVersoes`, a resposta inteira dessa leitura; `gravacao`, o que o
 * `insert`/`update` responde; `publicacao`, a função de publicar. Sem
 * programar, tudo responde bem. `criadas` guarda cada linha de versão mandada
 * ao `insert`.
 */
function banco(
  r: {
    agente?: Resposta;
    leituraDaVersao?: Resposta[];
    versoes?: unknown[];
    listaDeVersoes?: Resposta;
    gravacao?: Resposta;
    publicacao?: Resposta;
  } = {},
) {
  const leituras = [...(r.leituraDaVersao ?? [semErro(LINHA_DA_VERSAO)])];
  const apagadas: string[] = [];
  const criadas: Array<Record<string, unknown>> = [];
  const consultas: Array<{ colunas: string; filtros: Record<string, unknown> }> = [];
  const from = (tabela: string) => {
    let apagando = false;
    const c: Record<string, unknown> = {};
    for (const metodo of ["order", "limit", "update"]) c[metodo] = () => c;
    const consulta = { colunas: "", filtros: {} as Record<string, unknown> };
    consultas.push(consulta);
    c.select = (colunas: string) => {
      consulta.colunas = colunas;
      return c;
    };
    c.eq = (coluna: string, valor: unknown) => {
      consulta.filtros[coluna] = valor;
      return c;
    };
    c.insert = (linha: Record<string, unknown>) => {
      if (tabela === "ai_agent_versions") criadas.push(linha);
      return c;
    };
    c.delete = () => {
      apagando = true;
      return c;
    };
    c.maybeSingle = async () =>
      tabela === "ai_agents"
        ? (r.agente ?? semErro(LINHA_DO_AGENTE))
        : leituras.length > 1
          ? leituras.shift()
          : leituras[0];
    c.single = async () => r.gravacao ?? semErro({ id: NOVA, version_number: 2 });
    // A cadeia aguardada direto: a lista de versões, ou o `delete`.
    c.then = (ok: (v: Resposta) => unknown) => {
      if (apagando) apagadas.push(tabela);
      return Promise.resolve(r.listaDeVersoes ?? semErro(r.versoes ?? [])).then(ok);
    };
    return c;
  };
  return { from, rpc: async () => r.publicacao ?? semErro(null), apagadas, criadas, consultas };
}

const ator = { userId: null, apiTokenId: "tok-1", requestId: "req-publicar" };
const pedido = { orgId: ORG, agentId: AGENTE, versionId: VERSAO, ator };

/** A causa está no log, na linha da edição, com o ponto onde parou e o `request_id` do pedido. */
function esperaACausaNoLog(onde: string) {
  expect(logSpy).toHaveBeenCalledWith(
    "[ai_agents/edicao] a edição não concluiu",
    expect.objectContaining({ onde, organization_id: ORG, agent_id: AGENTE, request_id: "req-publicar", error: DETALHE }),
  );
}

beforeEach(() => {
  logSpy.mockClear();
  avisoSpy.mockClear();
});

describe("publicarVersao — a publicação não concluiu", () => {
  it("motivo interno: sai `internal_error` sem a causa, e a causa fica no log com o request_id", async () => {
    const r = await publicarVersao(banco({ publicacao: { data: null, error: { message: DETALHE } } }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    expect(logSpy).toHaveBeenCalledWith(
      "[ai_agents/edicao] a publicação não concluiu",
      expect.objectContaining({ organization_id: ORG, agent_id: AGENTE, request_id: "req-publicar", error: DETALHE }),
    );
  });

  it("CONTROLE: recusa de regra segue com o código dela, sem linha de falha", async () => {
    const r = await publicarVersao(
      banco({ publicacao: { data: null, error: { message: "credential_not_validated" } } }) as never,
      pedido,
    );

    expect(r).toEqual({ ok: false, error: "credential_not_validated" });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("a leitura da versão não respondeu: sai `internal_error`, não `version_not_found`", async () => {
    const r = await publicarVersao(banco({ leituraDaVersao: [FALHOU] }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("publicar.ler_versao");
  });

  it("a leitura da versão não respondeu já dentro da publicação: mesma resposta, e a causa fica no log", async () => {
    const r = await publicarVersao(banco({ leituraDaVersao: [semErro(LINHA_DA_VERSAO), FALHOU] }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    expect(logSpy).toHaveBeenCalledWith(
      "[ai_agents/publish] a leitura da versão não concluiu",
      expect.objectContaining({ request_id: "req-publicar", error: DETALHE }),
    );
  });

  it("CONTROLE: a versão que não existe segue `version_not_found`, sem linha de falha", async () => {
    const r = await publicarVersao(banco({ leituraDaVersao: [semErro(null)] }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "version_not_found" });
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("publicarVersao — publica-se o que foi visto", () => {
  // O rascunho que a caixa de publicar mostrou, e a mesma linha regravada depois.
  const VISTA = { ...LINHA_DA_VERSAO, system_prompt: "Atenda com calma.", knowledge_source_ids: ["material-1"] };
  const REGRAVADA = { ...VISTA, knowledge_source_ids: ["material-1", "material-2"] };
  const publicacao = semErro({
    agent_id: AGENTE,
    version_id: VERSAO,
    previous_version_id: null,
    published_at: "2026-12-23T12:00:00.000Z",
  });
  const vista = impressaoDaVersao(VISTA as never);

  it("a linha de agora é a que a pessoa viu: publica", async () => {
    const db = banco({ leituraDaVersao: [semErro(VISTA)], publicacao });
    const funcaoDePublicar = vi.spyOn(db, "rpc");

    const r = await publicarVersao(db as never, { ...pedido, impressaoVista: vista });

    expect(r).toMatchObject({ ok: true, data: { version_id: VERSAO } });
    expect(funcaoDePublicar).toHaveBeenCalledOnce();
  });

  it("o rascunho foi regravado depois: recusa com `rascunho_mudou`, e nada é publicado", async () => {
    const db = banco({ leituraDaVersao: [semErro(REGRAVADA)], publicacao });
    const funcaoDePublicar = vi.spyOn(db, "rpc");

    const r = await publicarVersao(db as never, { ...pedido, impressaoVista: vista });

    expect(r).toEqual({ ok: false, error: "rascunho_mudou" });
    expect(funcaoDePublicar, "publicou o que ninguém viu").not.toHaveBeenCalled();
    // Recusa de regra, não falha: sem linha de erro no log.
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("CONTROLE: sem impressão (quem publica sem caixa, como o MCP do CRM), publica como sempre", async () => {
    const db = banco({ leituraDaVersao: [semErro(REGRAVADA)], publicacao });
    const funcaoDePublicar = vi.spyOn(db, "rpc");

    const r = await publicarVersao(db as never, pedido);

    expect(r).toMatchObject({ ok: true, data: { version_id: VERSAO } });
    expect(funcaoDePublicar).toHaveBeenCalledOnce();
  });

  it("a versão que não existe segue `version_not_found`, com ou sem impressão", async () => {
    const r = await publicarVersao(banco({ leituraDaVersao: [semErro(null)] }) as never, { ...pedido, impressaoVista: vista });

    expect(r).toEqual({ ok: false, error: "version_not_found" });
  });
});

describe("publishAgentVersion — a leitura da versão", () => {
  const publicar = { orgId: ORG, agentId: AGENTE, versionId: VERSAO, quemPublicou: { requestId: "req-publicar" } };

  it("não respondeu: sai `internal_error`, e a causa fica no log com o request_id de quem publica", async () => {
    const r = await publishAgentVersion(banco({ leituraDaVersao: [FALHOU] }) as never, publicar);

    expect(r).toEqual({ ok: false, code: "internal_error", message: "version_read_failed" });
    expect(logSpy).toHaveBeenCalledWith(
      "[ai_agents/publish] a leitura da versão não concluiu",
      expect.objectContaining({
        organization_id: ORG,
        agent_id: AGENTE,
        version_id: VERSAO,
        request_id: "req-publicar",
        error: DETALHE,
        code: "57014",
      }),
    );
  });

  it("CONTROLE: a versão que não existe segue `version_not_found`, sem linha de falha", async () => {
    const r = await publishAgentVersion(banco({ leituraDaVersao: [semErro(null)] }) as never, publicar);

    expect(r).toEqual({ ok: false, code: "version_not_found", message: "version_not_found" });
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("reverterParaVersao — a reserva de modelo vai junto", () => {
  it("a origem tem reserva: a cópia grava as duas colunas", async () => {
    const reserva = { reserve_provider: "openai", reserve_model: "gpt-5-mini" };
    const db = banco({ leituraDaVersao: [semErro({ ...LINHA_DA_VERSAO, ...reserva }), semErro({ version_number: 4 })] });
    await reverterParaVersao(db as never, pedido);

    expect(db.criadas).toEqual([expect.objectContaining(reserva)]);
  });

  it("a origem não tem reserva: as duas colunas ficam nulas", async () => {
    const semReserva = { reserve_provider: null, reserve_model: null };
    const db = banco({ leituraDaVersao: [semErro({ ...LINHA_DA_VERSAO, ...semReserva }), semErro({ version_number: 4 })] });
    await reverterParaVersao(db as never, pedido);

    expect(db.criadas).toEqual([expect.objectContaining(semReserva)]);
  });
});

describe("reverterParaVersao — a reversão não concluiu", () => {
  it("a leitura da versão não respondeu: sai `internal_error`, não `version_not_found`", async () => {
    const r = await reverterParaVersao(banco({ leituraDaVersao: [FALHOU] }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("reverter.ler_versao");
  });

  it("a cópia da versão não foi gravada: sai `internal_error` sem a causa, e a causa fica no log", async () => {
    const r = await reverterParaVersao(banco({ gravacao: FALHOU }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("reverter.criar");
  });

  it("a publicação da cópia não entrou: sai `internal_error`, a causa fica no log e a cópia é apagada", async () => {
    const db = banco({ publicacao: { data: null, error: { message: DETALHE } } });
    const r = await reverterParaVersao(db as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    expect(logSpy).toHaveBeenCalledWith(
      "[ai_agents/edicao] a publicação não concluiu",
      expect.objectContaining({ organization_id: ORG, agent_id: AGENTE, request_id: "req-publicar", error: DETALHE }),
    );
    expect(db.apagadas).toEqual(["ai_agent_versions"]);
  });

  it("CONTROLE: a versão que não existe segue `version_not_found`, sem linha de falha", async () => {
    const r = await reverterParaVersao(banco({ leituraDaVersao: [semErro(null)] }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "version_not_found" });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("a leitura do assistente não respondeu: sai `internal_error`, não `not_found`, e a cópia não é criada", async () => {
    const db = banco({ agente: FALHOU });
    const r = await reverterParaVersao(db as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("reverter.ler_agente");
    expect(db.criadas).toEqual([]);
  });

  it("CONTROLE: o assistente que não existe segue `not_found`, sem linha de falha", async () => {
    const r = await reverterParaVersao(banco({ agente: semErro(null) }) as never, pedido);

    expect(r).toEqual({ ok: false, error: "not_found" });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("o maior número de versão não foi lido: sai `internal_error`, e a cópia não é criada", async () => {
    const db = banco({ leituraDaVersao: [semErro(LINHA_DA_VERSAO), FALHOU] });
    const r = await reverterParaVersao(db as never, pedido);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("reverter.ler_numero");
    expect(db.criadas).toEqual([]);
  });

  it("CONTROLE: com as leituras respondendo, a cópia leva o número seguinte ao maior e é publicada", async () => {
    const db = banco({
      leituraDaVersao: [semErro({ ...LINHA_DA_VERSAO, version_number: 3 })],
      publicacao: semErro({
        agent_id: AGENTE,
        version_id: NOVA,
        previous_version_id: null,
        published_at: "2026-01-01T00:00:00.000Z",
      }),
    });
    const r = await reverterParaVersao(db as never, pedido);

    expect(r).toMatchObject({ ok: true, data: { new_version_id: NOVA } });
    expect(db.criadas).toEqual([expect.objectContaining({ version_number: 4, status: "draft" })]);
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("salvarRascunhoDaVersao — a gravação não concluiu", () => {
  const RASCUNHO = {
    system_prompt: "Você é a recepção da clínica. Atenda com educação e agende.",
    provider: "anthropic",
    model: "claude-sonnet-5",
    credential_id: "d4d4d4d4-0000-4000-8000-000000000004",
    tool_ids: [],
    channel_session_id: "e5e5e5e5-0000-4000-8000-000000000005",
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: [],
    handoff_tool_enabled: true,
    cases_enabled: false,
    split_messages: false,
    split_max_chars: 600,
    followup: { enabled: false, flow_pointer_ids: [] },
    operator_enabled: false,
    operator_model: null,
    operator_tool_ids: [],
    pipeline_ids: [],
    knowledge_source_ids: [],
  };
  const salvar = { orgId: ORG, agentId: AGENTE, payload: RASCUNHO, ator };

  it("o rascunho em aberto não foi regravado: sai `internal_error` sem a causa, e a causa fica no log", async () => {
    const r = await salvarRascunhoDaVersao(
      banco({ versoes: [{ id: VERSAO, version_number: 1, status: "draft" }], gravacao: FALHOU }) as never,
      salvar,
    );

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("salvar_rascunho.atualizar");
  });

  it("o rascunho novo não foi gravado: sai `internal_error` sem a causa, e a causa fica no log", async () => {
    const r = await salvarRascunhoDaVersao(banco({ gravacao: FALHOU }) as never, salvar);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("salvar_rascunho.criar");
  });

  it("CONTROLE: com a gravação respondendo, o rascunho é salvo e não há linha de falha", async () => {
    const r = await salvarRascunhoDaVersao(banco() as never, salvar);

    expect(r).toMatchObject({ ok: true, data: { version_id: NOVA, criada: true } });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("rascunho CRIADO: o aviso é chamado com quem salvou — token (sem pessoa) ou a pessoa da tela", async () => {
    const db = banco();
    await salvarRascunhoDaVersao(db as never, salvar);
    await salvarRascunhoDaVersao(db as never, { ...salvar, ator: { ...ator, userId: "pessoa-1", apiTokenId: null } });

    expect(avisoSpy.mock.calls).toEqual([
      [db, { organizationId: ORG, agentId: AGENTE, userId: null }],
      [db, { organizationId: ORG, agentId: AGENTE, userId: "pessoa-1" }],
    ]);
  });

  it("rascunho REGRAVADO: o aviso é chamado do mesmo jeito", async () => {
    const db = banco({ versoes: [{ id: VERSAO, version_number: 1, status: "draft" }] });
    await salvarRascunhoDaVersao(db as never, salvar);

    expect(avisoSpy.mock.calls).toEqual([[db, { organizationId: ORG, agentId: AGENTE, userId: null }]]);
  });

  it("CONTROLE: o rascunho que não foi gravado não avisa", async () => {
    await salvarRascunhoDaVersao(banco({ gravacao: FALHOU }) as never, salvar);

    expect(avisoSpy).not.toHaveBeenCalled();
  });

  it("a leitura do assistente não respondeu: sai `internal_error`, não `not_found`, e nenhuma versão é criada", async () => {
    const db = banco({ agente: FALHOU });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("salvar_rascunho.ler_agente");
    expect(db.criadas).toEqual([]);
  });

  it("CONTROLE: o assistente que não existe segue `not_found`, sem linha de falha", async () => {
    const r = await salvarRascunhoDaVersao(banco({ agente: semErro(null) }) as never, salvar);

    expect(r).toEqual({ ok: false, error: "not_found" });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("a lista de versões não respondeu: sai `internal_error`, e nenhuma versão é criada", async () => {
    const db = banco({ listaDeVersoes: FALHOU });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("salvar_rascunho.ler_versoes");
    expect(db.criadas).toEqual([]);
  });

  it("CONTROLE: com rascunho em aberto na lista, é ele que é regravado, e nenhuma versão é criada", async () => {
    const db = banco({ versoes: [{ id: VERSAO, version_number: 1, status: "draft" }] });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toMatchObject({ ok: true, data: { version_id: VERSAO, criada: false } });
    expect(db.criadas).toEqual([]);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("o maior número de versão não foi lido: sai `internal_error`, e nenhuma versão é criada", async () => {
    const db = banco({ leituraDaVersao: [FALHOU] });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toEqual({ ok: false, error: "internal_error" });
    esperaACausaNoLog("salvar_rascunho.ler_numero");
    expect(db.criadas).toEqual([]);
  });

  it("CONTROLE: sem rascunho em aberto, a versão criada leva o número seguinte ao maior", async () => {
    const db = banco({ leituraDaVersao: [semErro({ version_number: 4 })] });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toMatchObject({ ok: true, data: { criada: true } });
    expect(db.criadas).toEqual([expect.objectContaining({ version_number: 5, status: "draft" })]);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("CONTROLE: assistente sem versão nenhuma: a primeira leva o número 1", async () => {
    const db = banco({ leituraDaVersao: [semErro(null)] });
    const r = await salvarRascunhoDaVersao(db as never, salvar);

    expect(r).toMatchObject({ ok: true, data: { criada: true } });
    expect(db.criadas).toEqual([expect.objectContaining({ version_number: 1, status: "draft" })]);
    expect(logSpy).not.toHaveBeenCalled();
  });

  describe("a reserva de modelo vai da versão publicada para o rascunho novo", () => {
    const COM_PUBLICADA = semErro({ ...LINHA_DO_AGENTE, published_version_id: VERSAO });
    const RESERVA = { reserve_provider: "openai", reserve_model: "gpt-5-mini" };
    const SEM_RESERVA = { reserve_provider: null, reserve_model: null };
    const NUMERO = semErro({ version_number: 4 });
    const LISTA = [{ id: VERSAO, version_number: 4, status: "published" }];
    const ANTIGA = "d4d4d4d4-0000-4000-8000-000000000004";
    const SEM_PUBLICADA = [
      { id: VERSAO, version_number: 2, status: "superseded" },
      { id: ANTIGA, version_number: 4, status: "superseded" },
    ];

    it("a publicada tem reserva: o rascunho novo grava as duas colunas", async () => {
      const db = banco({ agente: COM_PUBLICADA, versoes: LISTA, leituraDaVersao: [semErro(RESERVA), NUMERO] });
      const r = await salvarRascunhoDaVersao(db as never, salvar);

      expect(r).toMatchObject({ ok: true, data: { criada: true } });
      expect(db.criadas).toEqual([expect.objectContaining({ version_number: 5, ...RESERVA })]);
    });

    it("lê a reserva da versão publicada, presa à organização e ao assistente", async () => {
      const db = banco({ agente: COM_PUBLICADA, versoes: LISTA, leituraDaVersao: [semErro(RESERVA), NUMERO] });
      await salvarRascunhoDaVersao(db as never, salvar);

      expect(db.consultas).toContainEqual({
        colunas: "reserve_provider, reserve_model",
        filtros: { id: VERSAO, organization_id: ORG, agent_id: AGENTE },
      });
    });

    it("a publicada não tem reserva: as duas colunas ficam nulas", async () => {
      const db = banco({ agente: COM_PUBLICADA, versoes: LISTA, leituraDaVersao: [semErro(SEM_RESERVA), NUMERO] });
      await salvarRascunhoDaVersao(db as never, salvar);

      expect(db.criadas).toEqual([expect.objectContaining(SEM_RESERVA)]);
    });

    it("sem versão publicada: o rascunho novo herda a reserva da última versão", async () => {
      const db = banco({ versoes: SEM_PUBLICADA, leituraDaVersao: [semErro(RESERVA), NUMERO] });
      await salvarRascunhoDaVersao(db as never, salvar);

      expect(db.criadas).toEqual([expect.objectContaining(RESERVA)]);
      expect(db.consultas).toContainEqual({
        colunas: "reserve_provider, reserve_model",
        filtros: { id: ANTIGA, organization_id: ORG, agent_id: AGENTE },
      });
    });

    it("sem versão publicada e a leitura da última não respondeu: nada é gravado", async () => {
      const db = banco({ versoes: SEM_PUBLICADA, leituraDaVersao: [FALHOU, NUMERO] });
      const r = await salvarRascunhoDaVersao(db as never, salvar);

      expect(r).toEqual({ ok: false, error: "internal_error" });
      expect(db.criadas).toEqual([]);
      esperaACausaNoLog("salvar_rascunho.ler_reserva");
    });

    it("sem versão nenhuma: as duas colunas ficam nulas", async () => {
      const db = banco({ leituraDaVersao: [NUMERO] });
      await salvarRascunhoDaVersao(db as never, salvar);

      expect(db.criadas).toEqual([expect.objectContaining(SEM_RESERVA)]);
    });

    it("a leitura da reserva não respondeu: sai `internal_error`, e nada é gravado", async () => {
      const db = banco({ agente: COM_PUBLICADA, versoes: LISTA, leituraDaVersao: [FALHOU, NUMERO] });
      const r = await salvarRascunhoDaVersao(db as never, salvar);

      expect(r).toEqual({ ok: false, error: "internal_error" });
      expect(db.criadas).toEqual([]);
      esperaACausaNoLog("salvar_rascunho.ler_reserva");
    });
  });
});
