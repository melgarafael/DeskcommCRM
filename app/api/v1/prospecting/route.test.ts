/**
 * Token `dsk_` na prospecção (#1875, #2028): só configurar, pesquisar e pausar
 * passam por token (lista de permissão); iniciar e retomar campanha seguem
 * exigindo a tela, porque enviam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({
  validateBearerToken: vi.fn(),
  checkRateLimit: vi.fn(),
  pool: vi.fn(),
  activate: vi.fn(),
  arquivar: vi.fn(),
  desarquivar: vi.fn(),
  generate: vi.fn(),
  warn: vi.fn(),
  validateConfig: vi.fn(),
  assertCanalLivre: vi.fn(),
  enfileirar: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: deps.warn, error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: deps.pool }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: deps.checkRateLimit }));
vi.mock("@/lib/mcp/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/auth")>("@/lib/mcp/auth");
  return { ...actual, validateBearerToken: deps.validateBearerToken };
});
vi.mock("@/lib/prospecting/store", async () => ({
  // A conferência da prévia é a REAL: o teste do Retomar (#4359) pergunta se ela
  // recusa ANTES de enfileirar, e um dublê dela não responderia isso.
  exigirAprovacaoAntesDoPrimeiroContato: (
    await vi.importActual<typeof import("@/lib/prospecting/store")>("@/lib/prospecting/store")
  ).exigirAprovacaoAntesDoPrimeiroContato,
  enfileirarCandidatos: deps.enfileirar,
  activateCampaign: deps.activate,
  arquivarCampanha: deps.arquivar,
  desarquivarCampanha: deps.desarquivar,
  configureCredential: vi.fn(),
  createSearch: vi.fn(),
  validateConfig: deps.validateConfig,
  assertCanalLivre: deps.assertCanalLivre,
  withProspectingLock: vi.fn(),
}));
vi.mock("@/lib/agent-engine/agent/abordagem-de-formulario", () => ({
  gerarAbordagemDeFormulario: deps.generate,
}));

import { GET, POST } from "./route";
import { gerarAbordagemDeFormulario } from "@/lib/agent-engine/agent/abordagem-de-formulario";
import { requireRole } from "@/lib/auth/require-role";
import { audit } from "@/lib/audit";
import { ProspectingError } from "@/lib/prospecting/provider";
import { retomarCampanhasNaJanela } from "@/lib/prospecting/janela-da-campanha";
import { withProspectingLock } from "@/lib/prospecting/store";

const ID = "11111111-1111-4111-8111-111111111111";

function tokenPost(body: unknown) {
  return new NextRequest("http://localhost/api/v1/prospecting", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer dsk_abc" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.checkRateLimit.mockResolvedValue({ allowed: true });
  deps.pool.mockReturnValue({ query: vi.fn(async () => ({ rows: [{ id: ID }] })) });
  deps.validateBearerToken.mockResolvedValue({
    organizationId: "99999999-9999-4999-8999-999999999999",
    scopes: ["mcp:read", "mcp:write"],
    role: "admin",
    actor: { type: "api_token", id: "tok-1" },
    apiTokenId: "tok-1",
  });
});

describe("POST /api/v1/prospecting por token", () => {
  const CONFIG = {
    agent_id: ID,
    channel_session_id: ID,
    pipeline_id: ID,
    stage_id: ID,
    qualified_stage_id: ID,
    instruction: "Apresente a clínica com educação.",
    qualification: "Tem interesse em agendar avaliação.",
    legal_basis_ref: "legítimo interesse, registro 1",
  };

  it.each([
    ["start", { action: "start", id: ID, config: CONFIG }],
    ["resume", { action: "resume", id: ID }],
    // Spec 27: trocar as etiquetas de contato de uma campanha segue a régua do ritmo — fechada ao token.
    ["adjust_tags", { action: "adjust_tags", id: ID, contact_tags: ["estetica"] }],
    // #4570: editar o texto da campanha também é ato de quem está na tela.
    [
      "edit_briefing",
      {
        action: "edit_briefing",
        id: ID,
        instruction: "Ofereça uma auditoria gratuita do site.",
        qualification: "Confirmou que recebe pedidos pelo WhatsApp.",
        ofertas: ["site"],
      },
    ],
    ["completar_fichas", { action: "completar_fichas", id: ID }],
    // #4359: arquivar ESCONDE uma campanha da lista. Por token, esconderia uma
    // campanha que a pessoa nunca abriu — o gesto é de quem lê a tela.
    ["arquivar", { action: "arquivar", id: ID }],
    ["desarquivar", { action: "desarquivar", id: ID }],
  ])("%s responde 403 sem tocar no banco", async (_nome, body) => {
    const res = await POST(tokenPost(body));
    expect(res.status).toBe(403);
    expect(deps.pool).not.toHaveBeenCalled();
    expect(deps.activate).not.toHaveBeenCalled();
    expect(deps.arquivar).not.toHaveBeenCalled();
    expect(deps.desarquivar).not.toHaveBeenCalled();
  });

  it("pause segue aberto ao token", async () => {
    const res = await POST(tokenPost({ action: "pause", id: ID }));
    expect(res.status).toBe(200);
  });

  /**
   * #4847 — a campanha que a JANELA pausou pode ser pausada pela PESSOA.
   *
   * O simulador abaixo aplica o SQL do `update` da rota pelo que ele diz — o
   * `where` decide quem é aceito, o `set` decide o que muda — em vez de devolver
   * linha fixa. É isso que faz o teste morrer junto com o conserto: sem a
   * cláusula `or (status='paused' and pausada_pela_janela)` no `where`, a
   * campanha pausada pela janela não é aceita e a rota devolve 404 como hoje;
   * sem o `pausada_pela_janela=false` no `set`, a marca sobrevive e o tick a
   * retoma na abertura seguinte.
   */
  type LinhaPause = { status: string; pausada_pela_janela: boolean; error: string | null };
  /** O `where` do update, interpretado contra o estado da linha (de verdade). */
  function linhaAceita(onde: string, estado: LinhaPause): boolean {
    if (/\(status='running' or \(status='paused' and pausada_pela_janela\)\)/.test(onde))
      return (
        estado.status === "running" ||
        (estado.status === "paused" && estado.pausada_pela_janela)
      );
    if (/and status='running'/.test(onde)) return estado.status === "running";
    if (/and status='paused'/.test(onde)) {
      // A retomada AUTOMÁTICA da janela é guardada pela marca (sem ela, o tick
      // reabriria até a pausa da pessoa). A da ROTA não tem a marca no where:
      // quem aperta Retomar na tela retoma as duas.
      const soComMarca = /and pausada_pela_janela/.test(onde);
      return estado.status === "paused" && (!soComMarca || estado.pausada_pela_janela);
    }
    return true;
  }
  function bancoPause(estado: LinhaPause) {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith("select") && sql.includes("pausada_pela_janela and coalesce")) {
        // A varredura da retomada no tick: só quem tem a marca volta sozinha.
        return {
          rows:
            estado.pausada_pela_janela && estado.status === "paused"
              ? [
                  {
                    id: ID,
                    name: "Manhã",
                    channel_session_id: ID,
                    config: { janela: { dias: [1, 2, 3, 4, 5], inicio: 7, fim: 12 } },
                  },
                ]
              : [],
        };
      }
      if (sql.startsWith("select") && sql.includes("and status='paused'")) {
        // A leitura que a ROTA faz antes de retomar: a campanha pausada, com
        // configuração (a `validateConfig` da loja é dublê neste arquivo).
        return { rows: [{ id: ID, status: "paused", config: { instruction: "x" } }], rowCount: 1 };
      }
      if (!sql.startsWith("update prospecting_campaigns")) return { rows: [], rowCount: 0 };
      const onde = sql.slice(sql.indexOf(" where "));
      const set = sql.slice(sql.indexOf(" set "), sql.indexOf(" where "));
      if (!linhaAceita(onde, estado)) return { rows: [], rowCount: 0 };
      // `SET` vê o valor ANTIGO da linha (regra do Postgres): o `case` do erro
      // depende do estado de ANTES das escritas do mesmo update.
      if (
        /then null else error end/.test(set) &&
        estado.status === "paused" &&
        estado.pausada_pela_janela
      )
        estado.error = null;
      if (/set status='paused'/.test(set)) estado.status = "paused";
      if (/set status='running'/.test(set)) estado.status = "running";
      if (/pausada_pela_janela=false/.test(set)) estado.pausada_pela_janela = false;
      if (/pausada_pela_janela=true/.test(set)) estado.pausada_pela_janela = true;
      void params;
      return { rows: [{ id: ID }], rowCount: 1 };
    });
    return { estado, query };
  }

  const PAUSA_DA_JANELA: LinhaPause = {
    status: "paused",
    pausada_pela_janela: true,
    error: "Fora do horário da campanha. Ela volta sozinha na próxima abertura.",
  };

  it("A1: PAUSE numa campanha pausada pela janela responde 200 e grava a marca false", async () => {
    const banco = bancoPause({ ...PAUSA_DA_JANELA });
    deps.pool.mockReturnValue({ query: banco.query });
    const res = await POST(tokenPost({ action: "pause", id: ID }));
    expect(res.status).toBe(200);
    // A pausa é DEFINITIVA: a marca da volta automática cai, e o motivo que
    // prometia "volta sozinha na próxima abertura" sai do cartão.
    expect(banco.estado.pausada_pela_janela).toBe(false);
    expect(banco.estado.status).toBe("paused");
    expect(banco.estado.error).toBeNull();
  });

  it("A1: CONTROLE — pausar uma running segue aceitando pelo mesmo update", async () => {
    const banco = bancoPause({ status: "running", pausada_pela_janela: false, error: null });
    deps.pool.mockReturnValue({ query: banco.query });
    const res = await POST(tokenPost({ action: "pause", id: ID }));
    expect(res.status).toBe(200);
    expect(banco.estado.status).toBe("paused");
  });

  it("A1: CONTROLE — campanha pausada SEM a marca (pausa da pessoa) não é reaceita: 404 como sempre", async () => {
    const banco = bancoPause({ status: "paused", pausada_pela_janela: false, error: null });
    deps.pool.mockReturnValue({ query: banco.query });
    const res = await POST(tokenPost({ action: "pause", id: ID }));
    expect(res.status).toBe(404);
  });

  it("A3: o RESUME da rota limpa a marca — retomar por clique apaga a volta automática", async () => {
    // A retomada roda dentro do lock (dublê, como no `completar_fichas`), mas o
    // UPDATE é o CÓDIGO REAL da rota aplicado pelo simulador do A1: no fim, a
    // campanha voltou a `running` SEM a marca da janela.
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: "99999999-9999-4999-8999-999999999999" },
    } as never);
    deps.validateConfig.mockResolvedValue({ channel_session_id: ID });
    deps.assertCanalLivre.mockResolvedValue(undefined);
    const banco = bancoPause({ ...PAUSA_DA_JANELA });
    vi.mocked(withProspectingLock).mockImplementation(
      (async (_p: unknown, _o: unknown, fn: (d: unknown) => Promise<unknown>) =>
        fn({ query: banco.query })) as never,
    );
    const res = await POST(
      new NextRequest("http://localhost/api/v1/prospecting", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume", id: ID }),
      }),
    );
    expect(res.status).toBe(200);
    expect(banco.estado.status).toBe("running");
    expect(banco.estado.pausada_pela_janela).toBe(false);
  });

  it("A2: a pausa manual de campanha pausada pela janela NÃO volta sozinha na varredura do tick seguinte", async () => {
    // Terça 9h: DENTRO da janela seg-sex 7h-12h. Se a marca sobreviver à pausa
    // manual, a varredura de retomada do tick (`retomarCampanhasNaJanela`, o
    // módulo REAL, pelo mesmo UPDATE que o tick roda) devolve a campanha a
    // `running` — exatamente o que a pessoa tentou impedir ao apertar Pausar.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T09:00:00-03:00"));
    try {
      const banco = bancoPause({ ...PAUSA_DA_JANELA });
      deps.pool.mockReturnValue({ query: banco.query });
      const res = await POST(tokenPost({ action: "pause", id: ID }));
      expect(res.status).toBe(200);
      await retomarCampanhasNaJanela(
        { query: banco.query } as never,
        "99999999-9999-4999-8999-999999999999",
        new Date(),
        "America/Sao_Paulo",
      );
      // A campanha continua pausada: sem a marca, a varredura nem a enxerga.
      expect(banco.estado.status).toBe("paused");
      expect(banco.estado.pausada_pela_janela).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("A1-CONTROLE: uma campanha SEM pausa manual, pausada pela janela, volta sozinha na varredura (a marca é o sujeito)", async () => {
    // O lado que NÃO pode quebrar: a pausa da janela continua reversível só.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T09:00:00-03:00"));
    try {
      const banco = bancoPause({ ...PAUSA_DA_JANELA });
      deps.assertCanalLivre.mockResolvedValue(undefined);
      await retomarCampanhasNaJanela(
        { query: banco.query } as never,
        "99999999-9999-4999-8999-999999999999",
        new Date(),
        "America/Sao_Paulo",
      );
      expect(banco.estado.status).toBe("running");
    } finally {
      vi.useRealTimers();
    }
  });

  it("A4: o GET da lista devolve a coluna pausada_pela_janela no JSON da campanha", async () => {
    // O fake PROJETA a linha: devolve só as colunas que o SQL pede (checadas
    // pelo nome). Assim o teste é vermelho antes do conserto de verdade — sem
    // `c.pausada_pela_janela` no SELECT, o campo some do JSON como hoje.
    const LINHA = {
      id: ID,
      name: "Manhã",
      search: {},
      config: {},
      status: "paused",
      search_status: "succeeded",
      run_id: null,
      cost_usd: "0",
      result_count: 0,
      skipped_count: 0,
      error: null,
      next_send_at: "2026-11-17T10:00:00Z",
      created_at: "2026-11-10T10:00:00Z",
      channel_session_id: ID,
      pausada_pela_janela: true,
    };
    deps.pool.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (sql.includes("from prospecting_settings")) return { rows: [{ organization_id: ID }] };
        if (sql.includes("from organizations")) return { rows: [{ settings: {}, locale: null }] };
        if (sql.includes("from prospecting_campaigns c"))
          return {
            rows: [Object.fromEntries(Object.entries(LINHA).filter(([k]) => sql.includes(k)))],
          };
        return { rows: [] };
      }),
    });
    const res = await GET(
      new NextRequest("http://localhost/api/v1/prospecting", {
        headers: { authorization: "Bearer dsk_abc" },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { campaigns: Record<string, unknown>[] };
    };
    expect(body.data.campaigns[0]).toHaveProperty("pausada_pela_janela", true);
  });
});

describe("POST /api/v1/prospecting prever_abordagem sem contato", () => {
  const ORG = "99999999-9999-4999-8999-999999999999";
  const CAMPANHA = "22222222-2222-4222-8222-222222222222";
  const CANDIDATO = "33333333-3333-4333-8333-333333333333";
  const CONTATO = "44444444-4444-4434-8434-444444444444";
  const AGENTE = "55555555-5555-4555-8555-555555555555";

  const CONFIG = {
    agent_id: AGENTE,
    channel_session_id: "66666666-6666-4666-8666-666666666666",
    pipeline_id: "77777777-7777-4777-8777-777777777777",
    stage_id: "88888888-8888-4888-8888-888888888888",
    qualified_stage_id: "99999999-9999-4999-8999-999999999998",
    instruction: "Apresente a clínica com educação.",
    qualification: "Tem interesse em agendar avaliação.",
    daily_limit: 10,
    interval_minutes: 15,
    legal_basis_ref: "legítimo interesse, registro 1",
  };

  const SITE_OK = {
    ver: 1,
    classe: "site-ok",
    problemas: [],
    checklist: { tem: ["tel"], falta: [] },
    final_url: "https://vitta.test/",
    http_status: 200,
    tempo_ms: 300,
    conteudo_resumo: null,
    pagespeed: null,
    verificado_em: "2026-10-10T12:00:00.000Z",
    provisorio: false,
    tentativas: 0,
  };

  function linhaDoCandidato(contact_id: string | null) {
    return {
      id: CANDIDATO,
      data: {
        name: "Clínica Vitta",
        category: "Estética",
        address: "Rua X",
        website: "https://vitta.test/",
        rating: 4.8,
        reviews: 120,
        emails: [],
        socials: [],
        site: SITE_OK,
      },
      status: "queued",
      contact_id,
      config: CONFIG,
      search: { niche: "clínica" },
    };
  }

  function previaSessao(candidate_id: string) {
    return new NextRequest("http://localhost/api/v1/prospecting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "prever_abordagem", id: CAMPANHA, candidate_id }),
    });
  }

  beforeEach(() => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: ORG },
    } as never);
    deps.generate.mockResolvedValue({ ok: true, texto: "Olá! Vi o site de vocês." });
  });

  it("caso A: sem contato, leadId é null (nunca o id do candidato)", async () => {
    deps.pool.mockReturnValue({
      query: async (sql: string) =>
        sql.includes("from prospecting_candidates")
          ? { rows: [linhaDoCandidato(null)] }
          : { rows: [] },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    expect(vi.mocked(gerarAbordagemDeFormulario)).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ leadId: null }),
    );
    const chamada = vi.mocked(gerarAbordagemDeFormulario).mock.calls[0]![2] as { leadId: unknown };
    expect(chamada.leadId).not.toBe(CANDIDATO);
    expect(chamada.leadId).toBeNull();
    // A prévia deixou de ser somente leitura (B1): ela é guardada, e gravar
    // audita. O caso A continua sendo do leadId; a trilha é medida no caso C.
    const body = await res.json();
    expect(body.data.salva).toBe(true);
  });

  it("caso B: com contato, leadId é o contact_id", async () => {
    deps.pool.mockReturnValue({
      query: async (sql: string) =>
        sql.includes("from prospecting_candidates")
          ? { rows: [linhaDoCandidato(CONTATO)] }
          : { rows: [] },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    expect(vi.mocked(gerarAbordagemDeFormulario)).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ leadId: CONTATO }),
    );
  });

  it("caso C: sem site próprio (website vazio, sem veredito) deriva sem-site e responde 200", async () => {
    const base = linhaDoCandidato(null);
    deps.pool.mockReturnValue({
      query: async (sql: string) =>
        sql.includes("from prospecting_candidates")
          ? { rows: [{ ...base, data: { ...base.data, website: null, site: null } }] }
          : { rows: [] },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    expect(vi.mocked(gerarAbordagemDeFormulario)).toHaveBeenCalled();
  });

  it("campanha SEM agente: a prévia usa o agente PADRÃO da organização (e grava o agente dele)", async () => {
    const gravados: unknown[][] = [];
    deps.pool.mockReturnValue({
      query: async (sql: string, p?: unknown[]) => {
        if (/update prospecting_candidates/.test(sql)) gravados.push(p ?? []);
        if (sql.includes("join ai_agents")) return { rows: [{ config: CONFIG }] };
        if (sql.includes("from prospecting_candidates"))
          return { rows: [{ ...linhaDoCandidato(null), config: { instruction: "busca nova" } }] };
        return { rows: [] };
      },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    const chamada = vi.mocked(gerarAbordagemDeFormulario).mock.calls.at(-1)![2] as { agentId: string };
    expect(chamada.agentId).toBe(CONFIG.agent_id);
    expect((JSON.parse(String(gravados[0]![3])) as { agente_id: string }).agente_id).toBe(CONFIG.agent_id);
  });

  it("campanha SEM agente e SEM padrão na organização: 422 pedindo o agente", async () => {
    deps.pool.mockReturnValue({
      query: async (sql: string) =>
        sql.includes("from prospecting_candidates")
          ? { rows: [{ ...linhaDoCandidato(null), config: null }] }
          : { rows: [] },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(422);
  });

  it("caso D: com site na web e sem veredito continua 409 (a prévia precisa da auditoria)", async () => {
    const base = linhaDoCandidato(null);
    deps.pool.mockReturnValue({
      query: async (sql: string) =>
        sql.includes("from prospecting_candidates")
          ? { rows: [{ ...base, data: { ...base.data, site: null } }] }
          : { rows: [] },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(409);
    expect(vi.mocked(gerarAbordagemDeFormulario)).not.toHaveBeenCalled();
  });

  it("caso C: guarda a prévia no candidato e audita prospecting.preview_saved", async () => {
    const sqls: string[] = [];
    deps.pool.mockReturnValue({
      query: async (sql: string) => {
        sqls.push(sql);
        return sql.includes("from prospecting_candidates")
          ? { rows: [linhaDoCandidato(null)] }
          : { rows: [] };
      },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.salva).toBe(true);
    expect(body.data.mensagem).toBe("Olá! Vi o site de vocês.");
    const update = sqls.find((s) => /update prospecting_candidates/.test(s));
    expect(update, "a prévia precisa ser GRAVADA, não só devolvida").toBeTruthy();
    expect(update).toMatch(/organization_id\s*=\s*\$\d/);
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({ action: "prospecting.preview_saved" }),
    );
    // A mesma estratégia que a tela mostra sobe para o agente (par com o envio).
    const chamada = vi.mocked(gerarAbordagemDeFormulario).mock.calls[0]![2] as {
      instrucao: string;
      dados: Record<string, string>;
    };
    expect(chamada.instrucao).toContain("Estratégia de abordagem definida para este lead");
    expect(chamada.instrucao).toContain("Cenário: Site ok");
  });

  it("a prévia gera DO ZERO: mesmo com prévia válida guardada, não manda o rascunho e grava o agente", async () => {
    const params: unknown[][] = [];
    deps.pool.mockReturnValue({
      query: async (sql: string, p?: unknown[]) => {
        if (/update prospecting_candidates/.test(sql)) params.push(p ?? []);
        if (!sql.includes("from prospecting_candidates")) return { rows: [] };
        const linha = linhaDoCandidato(null);
        return {
          rows: [
            {
              ...linha,
              data: {
                ...linha.data,
                previa: {
                  texto: "RASCUNHO-ANTIGO",
                  baseada_em: `${SITE_OK.classe}@${SITE_OK.verificado_em}`,
                  gerada_em: "2026-10-10T00:00:00.000Z",
                  agente_id: "11111111-1111-4111-8111-111111111111",
                },
              },
            },
          ],
        };
      },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    const chamada = vi.mocked(gerarAbordagemDeFormulario).mock.calls.at(-1)![2] as {
      dados: Record<string, string>;
    };
    expect(chamada.dados["Rascunho de abordagem"]).toBeUndefined();
    const gravado = JSON.parse(String(params[0]![3])) as { agente_id: string };
    expect(gravado.agente_id).toBe(CONFIG.agent_id);
  });

  it("caso G: falha ao gravar é FAIL-OPEN — responde a prévia com salva:false e loga sem o texto", async () => {
    const sqls: string[] = [];
    deps.pool.mockReturnValue({
      query: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes("from prospecting_candidates")) return { rows: [linhaDoCandidato(null)] };
        if (/update prospecting_candidates/.test(sql)) throw new Error("db down");
        return { rows: [] };
      },
    });
    const res = await POST(previaSessao(CANDIDATO));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.salva).toBe(false);
    expect(body.data.mensagem, "a prévia não some porque a gravação falhou").toBe(
      "Olá! Vi o site de vocês.",
    );
    // Sem mutação efetiva, sem trilha.
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
    // O log NÃO pode carregar o texto da mensagem (LGPD: conteúdo do cliente).
    expect(deps.warn).toHaveBeenCalled();
    expect(JSON.stringify(deps.warn.mock.calls)).not.toContain("Olá! Vi o site de vocês.");
  });
});

describe("GET /api/v1/prospecting: configured segue o provedor (#2942)", () => {
  function poolCom(chaveSalva: boolean, settings: unknown) {
    return {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("from prospecting_settings"))
          return { rows: chaveSalva ? [{ organization_id: ID }] : [] };
        if (sql.includes("from organizations")) return { rows: [{ settings, locale: null }] };
        return { rows: [] };
      }),
    };
  }
  async function configured() {
    const res = await GET(
      new NextRequest("http://localhost/api/v1/prospecting", {
        headers: { authorization: "Bearer dsk_abc" },
      }),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { configured: boolean } }).data.configured;
  }

  it("local-http sem chave salva: configured=true (a URL é da instalação)", async () => {
    deps.pool.mockReturnValue(poolCom(false, { prospecting: { provider: "local-http" } }));
    expect(await configured()).toBe(true);
  });

  it("Apify (sem escolha) sem chave salva: configured=false, como sempre", async () => {
    deps.pool.mockReturnValue(poolCom(false, {}));
    expect(await configured()).toBe(false);
  });

  it("Apify com chave salva: configured=true", async () => {
    deps.pool.mockReturnValue(poolCom(true, {}));
    expect(await configured()).toBe(true);
  });

  it("escolha desconhecida sem chave: configured=false e a lista responde 200", async () => {
    deps.pool.mockReturnValue(poolCom(false, { prospecting: { provider: "nao-existe" } }));
    expect(await configured()).toBe(false);
  });
});

describe("POST /api/v1/prospecting completar_fichas (sessão de admin)", () => {
  const ORG = "99999999-9999-4999-8999-999999999999";
  const CAMPANHA = "22222222-2222-4222-8222-222222222222";
  const COM_REDES = { website: "https://clinica.test/", socials: ["https://instagram.com/clinica"] };
  const SO_SITE = { website: "https://ja.test/" };

  type Chamada = { text: string; params: unknown[] };

  /**
   * Banco de mentira do lock: devolve os candidatos da campanha e diz, por contato, se o
   * `update` escreveria (`precisam`). Registra cada SQL com os parâmetros, para o teste
   * provar o filtro de organização pelo que foi chamado.
   */
  function bancoDeCompletar(
    candidatos: { contact_id: string; data: object }[],
    precisam: Set<string>,
  ): Chamada[] {
    const chamadas: Chamada[] = [];
    const db = {
      query: vi.fn(async (text: string, params: unknown[] = []) => {
        chamadas.push({ text, params });
        if (text.includes("from prospecting_candidates"))
          return { rows: candidatos, rowCount: candidatos.length };
        if (text.includes("update public.contacts"))
          return { rows: [], rowCount: precisam.has(params[1] as string) ? 1 : 0 };
        if (text.includes("select 1 from public.contacts"))
          return {
            rows: precisam.has(params[1] as string) ? [{ "?column?": 1 }] : [],
            rowCount: 0,
          };
        return { rows: [], rowCount: 0 };
      }),
    };
    vi.mocked(withProspectingLock).mockImplementation(
      (async (_pool: unknown, _org: unknown, fn: (d: unknown) => Promise<unknown>) =>
        fn(db)) as never,
    );
    return chamadas;
  }

  function completar(corpo: Record<string, unknown> = {}) {
    return new NextRequest("http://localhost/api/v1/prospecting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "completar_fichas", id: CAMPANHA, ...corpo }),
    });
  }

  beforeEach(() => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: ORG },
    } as never);
  });

  it("aceita por sessão de admin e devolve as contagens", async () => {
    bancoDeCompletar(
      [
        { contact_id: "contato-1", data: COM_REDES },
        { contact_id: "contato-2", data: SO_SITE },
        { contact_id: "contato-3", data: {} },
      ],
      new Set(["contato-1"]),
    );
    const res = await POST(completar());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: unknown };
    expect(body.data).toEqual({ completadas: 1, ja_completas: 1, sem_links: 1, faltam: 0 });
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "prospecting.changed",
        organizationId: ORG,
        resourceId: CAMPANHA,
        metadata: { operation: "completar_fichas", completadas: 1, ja_completas: 1, sem_links: 1 },
      }),
    );
  });

  it("a trilha de auditoria não leva endereço nenhum", async () => {
    bancoDeCompletar([{ contact_id: "contato-1", data: COM_REDES }], new Set(["contato-1"]));
    await POST(completar());
    const trilha = JSON.stringify(vi.mocked(audit).mock.calls[0]![0]);
    expect(trilha).not.toContain("https://");
    expect(trilha).not.toContain("instagram.com");
  });

  it("com 101 contatos que precisam: grava 100 e devolve faltam 1", async () => {
    const candidatos = Array.from({ length: 101 }, (_, i) => ({
      contact_id: `contato-${i}`,
      data: SO_SITE,
    }));
    const chamadas = bancoDeCompletar(
      candidatos,
      new Set(candidatos.map((c) => c.contact_id)),
    );
    const res = await POST(completar());
    const body = (await res.json()) as { data: unknown };
    expect(body.data).toEqual({ completadas: 100, ja_completas: 0, sem_links: 0, faltam: 1 });
    expect(chamadas.filter((c) => c.text.includes("update public.contacts"))).toHaveLength(100);
  });

  it("toda leitura e escrita de contato filtra organization_id, vindo da sessão", async () => {
    const candidatos = Array.from({ length: 101 }, (_, i) => ({
      contact_id: `contato-${i}`,
      data: SO_SITE,
    }));
    const chamadas = bancoDeCompletar(
      candidatos,
      new Set(candidatos.map((c) => c.contact_id)),
    );
    await POST(completar());
    const contatos = chamadas.filter(
      (c) => c.text.includes("public.contacts") || c.text.includes("prospecting_candidates"),
    );
    expect(contatos.length).toBeGreaterThan(100);
    for (const c of contatos) {
      expect(c.text).toContain("organization_id");
      expect(c.params[0]).toBe(ORG);
    }
    const lista = chamadas.find((c) => c.text.includes("from prospecting_candidates"));
    expect(lista?.params).toEqual([ORG, CAMPANHA]);
  });

  it("organization_id no corpo é recusado com 422 e não toca no banco", async () => {
    const chamadas = bancoDeCompletar([], new Set());
    const res = await POST(completar({ organization_id: "outra-org" }));
    expect(res.status).toBe(422);
    expect(chamadas).toHaveLength(0);
  });
});

/**
 * #4359 — ARQUIVAR PELA TELA (sessão), NUNCA PELO TOKEN.
 *
 * A ação em si mora na loja (`arquivarCampanha`), onde está a prova de que nada é
 * apagado e de que a campanha rodando para. Aqui só se prova o CONTRATO da rota:
 * organização vem da sessão, o id vai como veio, e a trilha diz se houve mudança
 * de estado — "alguém arquivou" sem o nome da campanha não deixa conferir depois.
 */
describe("POST /api/v1/prospecting arquivar/desarquivar por sessão", () => {
  const ORG = "99999999-9999-4999-8999-999999999999";
  const CAMPANHA = "22222222-2222-4222-8222-222222222222";

  function pedido(action: "arquivar" | "desarquivar") {
    return new NextRequest("http://localhost/api/v1/prospecting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, id: CAMPANHA }),
    });
  }

  beforeEach(() => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: ORG },
    } as never);
  });

  it("arquivar chama a loja com a organização da SESSÃO e audita", async () => {
    deps.arquivar.mockResolvedValue({
      arquivada: true,
      ja_estava: false,
      status: "paused",
      arquivada_em: "2026-11-11T12:00:00.000Z",
    });
    const res = await POST(pedido("arquivar"));
    expect(res.status).toBe(200);
    expect(deps.arquivar).toHaveBeenCalledWith(deps.pool(), ORG, CAMPANHA);
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "prospecting.changed",
        organizationId: ORG,
        resourceId: CAMPANHA,
        metadata: expect.objectContaining({ operation: "arquivar", ja_estava: false }),
      }),
    );
  });

  it("desarquivar devolve a campanha à lista (arquivada:false)", async () => {
    deps.desarquivar.mockResolvedValue({
      arquivada: false,
      ja_estava: false,
      status: "paused",
      arquivada_em: null,
    });
    const res = await POST(pedido("desarquivar"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { arquivada: boolean } };
    expect(body.data.arquivada).toBe(false);
    expect(deps.desarquivar).toHaveBeenCalledWith(deps.pool(), ORG, CAMPANHA);
  });

  it("campanha de outra organização: 404 da loja chega como 404, não como 500", async () => {
    deps.arquivar.mockRejectedValue(new ProspectingError("Campanha não encontrada.", 404));
    const res = await POST(pedido("arquivar"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v1/prospecting resume enfileira as empresas adicionadas (#4359, item 2)", () => {
  const ORG = "99999999-9999-4999-8999-999999999999";
  const NOVA = { id: "c-nova", data: {}, phone: "+5511900001001", selected: true, automatic_sends: 0 };

  function retomada(novas: unknown[]) {
    const chamadas: string[] = [];
    const query = vi.fn(async (sql: string) => {
      chamadas.push(sql);
      if (sql.includes("from prospecting_campaigns") && sql.includes("status='paused'"))
        return { rows: [{ id: ID, status: "paused", config: { instruction: "x" } }], rowCount: 1 };
      if (sql.includes("from prospecting_candidates") && sql.includes("status='new'"))
        return { rows: novas, rowCount: novas.length };
      return { rows: [], rowCount: 1 };
    });
    vi.mocked(withProspectingLock).mockImplementation(
      (async (_p: unknown, _o: unknown, fn: (d: unknown) => Promise<unknown>) =>
        fn({ query })) as never,
    );
    return chamadas;
  }

  async function retomar() {
    return POST(
      new NextRequest("http://localhost/api/v1/prospecting", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume", id: ID }),
      }),
    );
  }

  beforeEach(() => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: ORG },
    } as never);
    deps.validateConfig.mockResolvedValue({ agent_id: ID, channel_session_id: ID });
    deps.assertCanalLivre.mockResolvedValue(undefined);
    deps.enfileirar.mockResolvedValue(undefined);
  });

  it("as empresas `new` da campanha pausada vão para a fila antes de ela voltar a rodar", async () => {
    const chamadas = retomada([NOVA]);
    const res = await retomar();
    expect(res.status).toBe(200);
    expect(deps.enfileirar).toHaveBeenCalledTimes(1);
    expect(deps.enfileirar.mock.calls[0]![2]).toBe(ORG);
    expect(deps.enfileirar.mock.calls[0]![5]).toEqual([NOVA]);
    expect(chamadas.some((sql) => sql.includes("set status='running'"))).toBe(true);
  });

  it("com aprovação da prévia ligada, empresa nova sem prévia dá 409 e nada vai para a fila", async () => {
    deps.validateConfig.mockResolvedValue({
      agent_id: ID,
      channel_session_id: ID,
      exigir_aprovacao_da_previa: true,
    });
    const chamadas = retomada([NOVA]);
    const res = await retomar();
    expect(res.status).toBe(409);
    expect(deps.enfileirar).not.toHaveBeenCalled();
    expect(chamadas.some((sql) => sql.includes("set status='running'"))).toBe(false);
  });

  it("número ocupado dá 409 ANTES de enfileirar: o `on_start` não deixa contato nem negócio para trás", async () => {
    deps.assertCanalLivre.mockRejectedValue(
      new ProspectingError("Outra campanha já está usando este número.", 409),
    );
    retomada([NOVA]);
    const res = await retomar();
    expect(res.status).toBe(409);
    expect(deps.enfileirar).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/prospecting start: a trilha diz quando a campanha sai sem a frase (#5819)", () => {
  const ORG = "99999999-9999-4999-8999-999999999999";
  const CONFIG = {
    agent_id: ID,
    channel_session_id: ID,
    pipeline_id: ID,
    stage_id: ID,
    qualified_stage_id: ID,
    instruction: "Apresente a clínica com educação.",
    qualification: "Tem interesse em agendar avaliação.",
    legal_basis_ref: "legítimo interesse, registro 1",
  };

  function iniciar(config: Record<string, unknown>) {
    return new NextRequest("http://localhost/api/v1/prospecting", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start", id: ID, config }),
    });
  }

  beforeEach(() => {
    deps.activate.mockResolvedValue({ started: true });
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u-1", idioma: "pt" },
      org: { orgId: ORG },
    } as never);
  });

  it("desligada: o metadata registra sem_frase_de_saida", async () => {
    const res = await POST(iniciar({ ...CONFIG, incluir_frase_de_saida: false }));
    expect(res.status).toBe(200);
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "prospecting.changed",
        organizationId: ORG,
        resourceId: ID,
        metadata: { operation: "start", sem_frase_de_saida: true },
      }),
    );
  });

  it.each([
    ["ausente", CONFIG],
    ["ligada", { ...CONFIG, incluir_frase_de_saida: true }],
  ])("%s: o metadata segue só com a operação", async (_nome, config) => {
    const res = await POST(iniciar(config));
    expect(res.status).toBe(200);
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { operation: "start" } }),
    );
  });
});
