import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/database.types";
import {
  contextoDaTelaRecebidoSchema,
  diagnosticarTela,
  diagnosticarTelaDoAgente,
  resolverTelaSegura,
} from "./contexto-da-tela";

function consulta(resultado: { data: unknown; error: unknown; count?: number | null }) {
  const cadeia: Record<string, ReturnType<typeof vi.fn>> & {
    then?: (resolve: (valor: typeof resultado) => unknown) => unknown;
  } = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    maybeSingle: vi.fn(async () => resultado),
    limit: vi.fn(async () => resultado),
  };
  cadeia.select!.mockReturnValue(cadeia);
  cadeia.eq!.mockReturnValue(cadeia);
  cadeia.in!.mockReturnValue(cadeia);
  cadeia.order!.mockReturnValue(cadeia);
  cadeia.then = (resolve) => resolve(resultado);
  return cadeia;
}

describe("contexto seguro da tela do assistente", () => {
  it("explica uma incompatibilidade de schema sem afirmar que a agenda está vazia", async () => {
    const tipos = consulta({ data: null, error: { code: "42703" } });
    const db = { from: () => tipos } as unknown as SupabaseClient<Database>;
    const resultado = await diagnosticarTela(db, "empresa", resolverTelaSegura("/app/agenda"));
    expect(resultado).toMatchObject({
      estado: "indisponivel",
      verificacoes_indisponiveis: [expect.stringContaining("versão do banco")],
    });
    expect(resultado).not.toHaveProperty("agenda");
  });

  it("encaminha ao tipo ativo que precisa de responsável e respeita a agenda por serviço", async () => {
    const padrao = {
      id: "1",
      name: "Consulta",
      is_active: true,
      default_owner_user_id: null,
      service_enabled: false,
    };
    const tipos = consulta({
      data: [
        padrao,
        { ...padrao, id: "2", service_enabled: true },
        { ...padrao, id: "3", is_active: false },
        { ...padrao, id: "4", default_owner_user_id: "pessoa" },
      ],
      error: null,
    });
    const db = { from: () => tipos } as unknown as SupabaseClient<Database>;
    const resultado = await diagnosticarTela(db, "empresa", resolverTelaSegura("/app/agenda"));
    expect(tipos.eq).toHaveBeenCalledWith("organization_id", "empresa");
    expect(resultado).toMatchObject({
      agenda: { tipos_ativos: 3, tipos_ativos_sem_responsavel: 1 },
    });
    expect(resultado?.links_seguros.filter((acao) => acao.href.includes("#"))).toEqual([
      { rotulo: "Consulta", href: "/app/settings/tenant/agenda#tipo-1" },
    ]);
  });

  it("reconhece a tela de agente e preserva somente o UUID validado", () => {
    const id = "aaf177af-889e-48b4-ae1f-9d8119b82ee2";
    expect(resolverTelaSegura(`/app/ai/agents/${id}`)).toEqual({
      id: "agente",
      nome: "Configuração do agente",
      caminho: `/app/ai/agents/${id}`,
      recurso_id: id,
      pode_diagnosticar: true,
    });
  });

  it("não transforma caminho arbitrário em recurso consultável", () => {
    expect(resolverTelaSegura("/app/qualquer/tabela/segredo")).toEqual({
      id: "aplicativo",
      nome: "Aplicativo",
      caminho: "/app",
      pode_diagnosticar: false,
    });
  });

  it.each([
    ["/app/ai/followups/aaf177af-889e-48b4-ae1f-9d8119b82ee2", "followup"],
    ["/app/webhooks/automacoes/aaf177af-889e-48b4-ae1f-9d8119b82ee2", "automacao"],
    ["/app/assistente/aaf177af-889e-48b4-ae1f-9d8119b82ee2", "studio"],
    ["/app/settings/tenant/agenda", "agenda"],
    ["/app/connections", "configuracoes"],
  ])("reconhece %s como superfície diagnosticável", (pathname, id) => {
    expect(resolverTelaSegura(pathname)).toMatchObject({ id, pode_diagnosticar: true });
  });

  it("recusa URL externa e chaves adicionais", () => {
    expect(
      contextoDaTelaRecebidoSchema.safeParse({ pathname: "https://exemplo.test/app" }).success,
    ).toBe(false);
    expect(
      contextoDaTelaRecebidoSchema.safeParse({
        pathname: "/app/agenda",
        organization_id: "forjado",
      }).success,
    ).toBe(false);
  });

  it("diagnostica o agente somente dentro da organização da sessão", async () => {
    const agente = consulta({
      data: {
        id: "aaf177af-889e-48b4-ae1f-9d8119b82ee2",
        name: "Recepção",
        is_active: true,
        archived_at: null,
        paused_at: null,
        operation_mode: "automatic",
        published_version_id: "baf177af-889e-48b4-ae1f-9d8119b82ee2",
      },
      error: null,
    });
    const versao = consulta({
      data: {
        id: "baf177af-889e-48b4-ae1f-9d8119b82ee2",
        tool_ids: ["crm_find_free_slots", "crm_book_appointment"],
        operator_tool_ids: [],
        credential_id: null,
        channel_session_id: "caf177af-889e-48b4-ae1f-9d8119b82ee2",
        status: "published",
      },
      error: null,
    });
    const tipos = consulta({ data: null, error: null, count: 0 });
    const canal = consulta({ data: { status: "STOPPED", archived_at: null }, error: null });
    const execucoes = consulta({
      data: [
        {
          status: "failed",
          error_code: "agenda_sem_responsavel",
          created_at: "2026-11-05T12:00:00Z",
        },
      ],
      error: null,
    });
    const tabelas = {
      ai_agents: agente,
      ai_agent_versions: versao,
      calendar_event_types: tipos,
      channel_sessions: canal,
      ai_agent_runs: execucoes,
    };
    const from = vi.fn((tabela: keyof typeof tabelas) => tabelas[tabela]);
    const db = { from } as unknown as SupabaseClient<Database>;
    const tela = resolverTelaSegura("/app/ai/agents/aaf177af-889e-48b4-ae1f-9d8119b82ee2");

    const resultado = await diagnosticarTelaDoAgente(db, "org-da-sessao", tela);

    expect(resultado?.problemas_encontrados).toEqual(
      expect.arrayContaining([
        "Não existe tipo de agendamento ativo.",
        "O canal selecionado está com estado STOPPED.",
        "A execução mais recente registrou falha ou código de erro.",
      ]),
    );
    for (const cadeia of Object.values(tabelas)) {
      expect(cadeia.eq).toHaveBeenCalledWith("organization_id", "org-da-sessao");
    }
  });

  it("diagnostica follow-up sem consultar a organização recebida do navegador", async () => {
    const fluxo = consulta({
      data: {
        id: "aaf177af-889e-48b4-ae1f-9d8119b82ee2",
        name: "Retomar contato",
        status: "disabled",
        active_version_id: null,
      },
      error: null,
    });
    const inscricoes = consulta({
      data: [{ status: "active", last_error: "conteúdo que não deve sair" }],
      error: null,
      count: 1,
    });
    const tabelas = { followup_flow_pointers: fluxo, followup_enrollments: inscricoes };
    const db = {
      from: vi.fn((tabela: keyof typeof tabelas) => tabelas[tabela]),
    } as unknown as SupabaseClient<Database>;
    const tela = resolverTelaSegura("/app/ai/followups/aaf177af-889e-48b4-ae1f-9d8119b82ee2");

    const resultado = await diagnosticarTela(db, "org-da-sessao", tela);

    expect(resultado).toMatchObject({
      tipo: "followup",
      estado: "verificado",
      followup: { status: "disabled", versao_publicada: false },
    });
    expect(JSON.stringify(resultado)).not.toContain("conteúdo que não deve sair");
    expect(fluxo.eq).toHaveBeenCalledWith("organization_id", "org-da-sessao");
    expect(inscricoes.eq).toHaveBeenCalledWith("organization_id", "org-da-sessao");
  });

  it("resume canais sem devolver telefone, token ou metadados", async () => {
    const canais = consulta({
      data: [
        {
          status: "WORKING",
          archived_at: null,
          consecutive_health_fails: 0,
          last_health_check_at: "2026-11-06T12:00:00Z",
        },
        {
          status: "STOPPED",
          archived_at: null,
          consecutive_health_fails: 2,
          last_health_check_at: "2026-11-06T12:00:00Z",
        },
      ],
      error: null,
    });
    const db = {
      from: vi.fn(() => canais),
    } as unknown as SupabaseClient<Database>;

    const resultado = await diagnosticarTela(
      db,
      "org-da-sessao",
      resolverTelaSegura("/app/connections"),
    );

    expect(resultado).toMatchObject({
      tipo: "canais",
      canais: { total: 2, funcionando: 1, com_problema: 1 },
    });
    expect(canais.select).toHaveBeenCalledWith(
      "status,archived_at,consecutive_health_fails,last_health_check_at",
    );
    expect(canais.eq).toHaveBeenCalledWith("organization_id", "org-da-sessao");
  });
});
