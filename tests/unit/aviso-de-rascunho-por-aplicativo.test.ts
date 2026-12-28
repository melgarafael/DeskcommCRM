/**
 * RASCUNHO SALVO POR UM APLICATIVO CONECTADO AVISA NA CENTRAL.
 *
 * Um rascunho salvo por token (o servidor MCP do CRM ou a API) não vai ao ar,
 * mas ninguém ficava sabendo que ele existia. O aviso nomeia o agente e leva à
 * tela dele. O que este arquivo cobra:
 *
 *   - nasce quando quem salvou foi um token, e NÃO quando foi a pessoa pela tela;
 *   - não se repete a cada salvamento do mesmo rascunho;
 *   - é da empresa do rascunho — nem lê agente de outra, nem se cala por causa
 *     do aviso de outra;
 *   - as duas rotas da API que gravam rascunho chamam o aviso com quem gravou
 *     (a terceira porta, `salvarRascunhoDaVersao`, é cobrada em
 *     `lib/ai/agents/edicao.test.ts`).
 *
 * O dublê aplica os filtros que o código manda (`eq`, `in`), como o PostgREST:
 * sem isso, um teste de empresa passaria sem medir nada.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  logs: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  aviso: vi.fn(),
  autenticacao: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({ logger: h.logs }));
// O aviso é o de verdade, com um espião na frente: as rotas chamam ESTE módulo.
vi.mock("@/lib/ai/agents/aviso-de-rascunho-por-aplicativo", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ai/agents/aviso-de-rascunho-por-aplicativo")>();
  h.aviso.mockImplementation(real.avisaRascunhoPorAplicativo);
  return { ...real, avisaRascunhoPorAplicativo: h.aviso };
});
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: h.autenticacao,
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// O escopo (funis, materiais, chave) não é o assunto daqui: sempre vale.
vi.mock("@/lib/ai/agents/escopo", () => ({
  validarEscopoDaVersao: vi.fn(async () => ({ ok: true })),
  codigoDoEscopo: () => "escopo_invalido",
  mensagemDoEscopo: () => "Escopo inválido.",
}));

import { avisaRascunhoPorAplicativo } from "@/lib/ai/agents/aviso-de-rascunho-por-aplicativo";
import { AVISO_DE_RASCUNHO_POR_APLICATIVO } from "@/lib/i18n/avisos-da-central";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { POLITICAS_DE_AVISO, REFERENCIAS_DE_AVISO } from "@/lib/ai/inbox-destino";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const AGENTE = "33333333-3333-4333-8333-333333333333";
const VERSAO = "44444444-4444-4444-8444-444444444444";
const PESSOA = "55555555-5555-4555-8555-555555555555";

type Linha = Record<string, unknown>;

interface Duble {
  agentes?: Linha[];
  avisos?: Linha[];
  versoes?: Linha[];
  locale?: string;
  erroNoInsert?: boolean;
}

/** Banco de mentira: filtra por `eq`/`in` de verdade e guarda o que foi inserido. */
function banco(d: Duble = {}) {
  const tabelas: Record<string, Linha[]> = {
    organizations: [
      { id: ORG_A, locale: d.locale ?? "pt-BR" },
      { id: ORG_B, locale: "pt-BR" },
    ],
    ai_agents: d.agentes ?? [{ id: AGENTE, organization_id: ORG_A, name: "Recepção", kind: "mcp_agent", archived_at: null }],
    agent_inbox_items: d.avisos ?? [],
    ai_agent_versions: d.versoes ?? [
      { id: VERSAO, organization_id: ORG_A, agent_id: AGENTE, status: "draft", version_number: 3, followup: {} },
    ],
  };
  const filtrosDe: Record<string, string[]> = {};
  return {
    tabelas,
    filtrosDe,
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let carga: Linha | null = null;
      const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        eq: (c: string, v: unknown) => {
          (filtrosDe[tabela] ??= []).push(c);
          filtros.push((l) => l[c] === v);
          return q;
        },
        in: (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), q),
        update: (v: Linha) => ((carga = v), q),
        insert: (v: Linha) => {
          carga = v;
          if (tabela === "agent_inbox_items") {
            if (d.erroNoInsert) return Promise.resolve({ data: null, error: { message: "sem vaga" } });
            (tabelas[tabela] ??= []).push({ status: "open", ...v });
            return Promise.resolve({ data: null, error: null });
          }
          return q;
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        single: async () => ({ data: { id: VERSAO, ...(linhas()[0] ?? {}), ...(carga ?? {}) }, error: null }),
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: linhas(), error: null }).then(ok),
      };
      return q;
    },
  };
}

const porAplicativo = { organizationId: ORG_A, agentId: AGENTE, userId: null };

beforeEach(() => {
  h.logs.warn.mockClear();
  h.aviso.mockClear();
});

describe("avisaRascunhoPorAplicativo", () => {
  it("rascunho salvo por um aplicativo conectado abre o aviso, com o nome do agente e o botão que leva à tela dele", async () => {
    const db = banco();

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(true);

    expect(db.tabelas.agent_inbox_items).toEqual([
      {
        status: "open",
        organization_id: ORG_A,
        kind: "other",
        severity: "info",
        title: "Um aplicativo conectado preparou um rascunho do agente «Recepção»",
        body: expect.stringContaining("salvou um rascunho do agente «Recepção». Nada foi ao ar"),
        ref_kind: "ai_agent",
        ref_id: AGENTE,
      },
    ]);
    // O botão que a Central monta para esse par: "Revisar agente", na tela dele.
    expect(POLITICAS_DE_AVISO.other.refs).toContain("ai_agent");
    expect(REFERENCIAS_DE_AVISO.ai_agent.rotulo).toBe("Revisar agente");
    expect(REFERENCIAS_DE_AVISO.ai_agent.href(AGENTE)).toBe(`/app/ai/agents/${AGENTE}`);
  });

  it("rascunho salvo pela TELA não abre aviso — e nem chega a consultar o banco", async () => {
    const db = banco();
    const from = vi.spyOn(db, "from");

    expect(await avisaRascunhoPorAplicativo(db as never, { ...porAplicativo, userId: PESSOA })).toBe(false);

    expect(db.tabelas.agent_inbox_items).toEqual([]);
    expect(from).not.toHaveBeenCalled();
  });

  it("não repete: o segundo salvamento do mesmo rascunho não abre outro aviso, aberto ou já visto", async () => {
    const db = banco();
    await avisaRascunhoPorAplicativo(db as never, porAplicativo);

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(false);
    expect(db.tabelas.agent_inbox_items).toHaveLength(1);

    (db.tabelas.agent_inbox_items?.[0] as Linha).status = "ack";
    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(false);
    expect(db.tabelas.agent_inbox_items).toHaveLength(1);
  });

  it("resolvido o aviso, o próximo rascunho avisa de novo", async () => {
    const db = banco();
    await avisaRascunhoPorAplicativo(db as never, porAplicativo);
    (db.tabelas.agent_inbox_items?.[0] as Linha).status = "resolved";

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(true);
    expect(db.tabelas.agent_inbox_items).toHaveLength(2);
  });

  it("o aviso de OUTRA empresa, com o mesmo título e o mesmo agente, não cala o desta", async () => {
    const db = banco({
      avisos: [
        {
          status: "open",
          organization_id: ORG_B,
          kind: "other",
          ref_kind: "ai_agent",
          ref_id: AGENTE,
          title: "Um aplicativo conectado preparou um rascunho do agente «Recepção»",
        },
      ],
    });

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(true);

    expect(db.tabelas.agent_inbox_items?.filter((a) => a.organization_id === ORG_A)).toHaveLength(1);
    expect(db.filtrosDe.agent_inbox_items).toContain("organization_id");
  });

  it("agente de OUTRA empresa não vira aviso nesta: o nome dele nem é lido", async () => {
    const db = banco({
      agentes: [{ id: AGENTE, organization_id: ORG_B, name: "Agente da outra empresa" }],
    });

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(false);

    expect(db.tabelas.agent_inbox_items).toEqual([]);
    expect(db.filtrosDe.ai_agents).toEqual(expect.arrayContaining(["id", "organization_id"]));
  });

  it("o texto é gravado no idioma da organização", async () => {
    const db = banco({ locale: "es" });

    await avisaRascunhoPorAplicativo(db as never, porAplicativo);

    expect(db.tabelas.agent_inbox_items?.[0]?.title).toBe(
      "Una aplicación conectada preparó un borrador del agente «Recepção»",
    );
    expect(DICIONARIO[AVISO_DE_RASCUNHO_POR_APLICATIVO.corpo]?.es).toContain("«{nome}»");
  });

  it("nunca lança: se o aviso não entrar, o rascunho já salvo não vira erro — fica o registro no log", async () => {
    const db = banco({ erroNoInsert: true });

    expect(await avisaRascunhoPorAplicativo(db as never, porAplicativo)).toBe(false);

    expect(h.logs.warn).toHaveBeenCalledWith(
      "[rascunho-por-aplicativo] não abri o aviso na Central",
      expect.objectContaining({ organizationId: ORG_A, agentId: AGENTE, error: expect.stringContaining("sem vaga") }),
    );
  });
});

describe("as rotas da API que gravam rascunho chamam o aviso com quem gravou", () => {
  const corpoDeVersao = {
    system_prompt: "Atenda bem.",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    credential_id: "66666666-6666-4666-8666-666666666666",
    channel_session_id: "77777777-7777-4777-8777-777777777777",
  };

  function entrar(quem: "token" | "pessoa") {
    h.autenticacao.mockResolvedValue({
      ok: true,
      organizationId: ORG_A,
      idioma: "pt-BR",
      actor: quem === "token" ? { type: "api_token", id: "tok-1" } : { type: "user", id: PESSOA },
      apiTokenId: quem === "token" ? "tok-1" : null,
    });
  }

  async function regravar(db: ReturnType<typeof banco>) {
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await import("@/app/api/v1/ai/agents/[id]/versions/[vid]/route");
    return PATCH(
      new NextRequest(`http://localhost/api/v1/ai/agents/${AGENTE}/versions/${VERSAO}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ system_prompt: "Atenda melhor." }),
      }),
      { params: Promise.resolve({ id: AGENTE, vid: VERSAO }) },
    );
  }

  async function criar(db: ReturnType<typeof banco>) {
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { POST } = await import("@/app/api/v1/ai/agents/[id]/versions/route");
    return POST(
      new NextRequest(`http://localhost/api/v1/ai/agents/${AGENTE}/versions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corpoDeVersao),
      }),
      { params: Promise.resolve({ id: AGENTE }) },
    );
  }

  it("regravar o rascunho por token: avisa, e o aviso entra na Central da empresa do token", async () => {
    entrar("token");
    const db = banco();

    expect((await regravar(db)).status).toBe(200);

    expect(h.aviso).toHaveBeenCalledWith(db, { organizationId: ORG_A, agentId: AGENTE, userId: null });
    await vi.waitFor(() => expect(db.tabelas.agent_inbox_items).toHaveLength(1));
  });

  it("regravar o rascunho com a sessão da pessoa: o aviso recebe quem gravou e não abre nada", async () => {
    entrar("pessoa");
    const db = banco();

    expect((await regravar(db)).status).toBe(200);

    expect(h.aviso).toHaveBeenCalledWith(db, { organizationId: ORG_A, agentId: AGENTE, userId: PESSOA });
    await h.aviso.mock.results[0]?.value;
    expect(db.tabelas.agent_inbox_items).toEqual([]);
  });

  it("criar um rascunho por token: avisa", async () => {
    entrar("token");
    const db = banco();

    expect((await criar(db)).status).toBe(201);

    expect(h.aviso).toHaveBeenCalledWith(db, { organizationId: ORG_A, agentId: AGENTE, userId: null });
    await vi.waitFor(() => expect(db.tabelas.agent_inbox_items).toHaveLength(1));
  });

  it("criar um rascunho com a sessão da pessoa: não abre nada", async () => {
    entrar("pessoa");
    const db = banco();

    expect((await criar(db)).status).toBe(201);

    expect(h.aviso).toHaveBeenCalledWith(db, { organizationId: ORG_A, agentId: AGENTE, userId: PESSOA });
    await h.aviso.mock.results[0]?.value;
    expect(db.tabelas.agent_inbox_items).toEqual([]);
  });

  it("CONTROLE: o rascunho recusado (versão que não é rascunho) não avisa", async () => {
    entrar("token");
    const db = banco({
      versoes: [{ id: VERSAO, organization_id: ORG_A, agent_id: AGENTE, status: "published", followup: {} }],
    });

    expect((await regravar(db)).status).toBe(409);

    expect(h.aviso).not.toHaveBeenCalled();
  });
});
