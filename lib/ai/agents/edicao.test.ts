/**
 * A EDIÇÃO E A PUBLICAÇÃO QUE NÃO CONCLUÍRAM POR MOTIVO INTERNO REGISTRAM A CAUSA.
 *
 * `salvarRascunhoDaVersao`, `publicarVersao` e `reverterParaVersao` devolvem
 * `internal_error` sem mensagem quando a leitura ou a gravação não conclui fora
 * das recusas de regra. Quem recebe esse código procura a causa no log, pelo
 * `request_id` do pedido: ela tem de estar lá. E a leitura da versão que não
 * respondeu não se confunde com "versão não encontrada".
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

const { publicarVersao, reverterParaVersao, salvarRascunhoDaVersao } = await import("./edicao");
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
 * Banco programável. `leituraDaVersao` é o que cada leitura de UMA versão
 * responde, em ordem (a última resposta vale para as seguintes); `versoes`, a
 * lista de versões do agente; `gravacao`, o que o `insert`/`update` responde;
 * `publicacao`, a função de publicar. Sem programar, tudo responde bem.
 */
function banco(
  r: { leituraDaVersao?: Resposta[]; versoes?: unknown[]; gravacao?: Resposta; publicacao?: Resposta } = {},
) {
  const leituras = [...(r.leituraDaVersao ?? [semErro(LINHA_DA_VERSAO)])];
  const apagadas: string[] = [];
  const from = (tabela: string) => {
    let apagando = false;
    const c: Record<string, unknown> = {};
    for (const metodo of ["select", "eq", "order", "limit", "insert", "update"]) c[metodo] = () => c;
    c.delete = () => {
      apagando = true;
      return c;
    };
    c.maybeSingle = async () =>
      tabela === "ai_agents" ? semErro(LINHA_DO_AGENTE) : leituras.length > 1 ? leituras.shift() : leituras[0];
    c.single = async () => r.gravacao ?? semErro({ id: NOVA, version_number: 2 });
    // A cadeia aguardada direto: a lista de versões, ou o `delete`.
    c.then = (ok: (v: Resposta) => unknown) => {
      if (apagando) apagadas.push(tabela);
      return Promise.resolve(semErro(r.versoes ?? [])).then(ok);
    };
    return c;
  };
  return { from, rpc: async () => r.publicacao ?? semErro(null), apagadas };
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

beforeEach(() => logSpy.mockClear());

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
});
