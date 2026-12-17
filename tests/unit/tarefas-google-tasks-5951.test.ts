/**
 * A TAREFA DO CRM VIRA TAREFA NO GOOGLE TASKS — E NÃO DUPLICA (#5951).
 *
 * O teste atravessa o HANDLER de verdade (o mesmo que a rota REST e a tool MCP
 * chamam) com um dublê de banco em memória, um dublê do admin client e um
 * `fetch` falso. É o caminho inteiro: criar a tarefa no CRM → gravar o par →
 * editar/concluir → reexportar.
 *
 * As três perguntas que este arquivo responde:
 *
 *  1. criar a tarefa com responsável que tem conexão Google com o escopo de
 *     tarefas faz UM POST e grava o vínculo em `crm_task_google_tasks`;
 *  2. editar/concluir a MESMA tarefa faz PATCH no id remoto e envia
 *     `status: "completed"` — nunca um segundo POST;
 *  3. reexecutar não cria tarefa remota nenhuma de novo.
 *
 * O que NÃO é chamado também importa: tarefa sem responsável, conexão sem o
 * escopo de tarefas ou falha do Google não podem derrubar a escrita já gravada
 * no CRM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ESCOPO_TAREFAS_GOOGLE, ESCOPOS_OBRIGATORIOS } from "@/lib/agenda/google/oauth";

const ambiente = vi.hoisted(() => ({ admin: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ambiente.admin,
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/tarefas/atividade", () => ({
  registraAtividadeDaTarefa: vi.fn(async () => undefined),
}));
vi.mock("@/lib/tarefas/responsavel", () => ({ conferirResponsavel: vi.fn(async () => "ok") }));
vi.mock("@/lib/tarefas/demanda", () => ({ conferirDemanda: vi.fn(async () => "ok") }));
vi.mock("@/lib/tarefas/negocio-da-tarefa", () => ({
  COLUNAS_DA_TAREFA: "*",
  anexarNegocioDaTarefa: vi.fn(async (_db: unknown, _org: string, tarefas: unknown[]) => tarefas),
  conferirNegocioEContato: vi.fn(async () => "aceitos"),
}));
vi.mock("@/lib/tarefas/recorrencia", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tarefas/recorrencia")>()),
  criarProximaSemDerrubar: vi.fn(async () => null),
}));
vi.mock("@/lib/db", () => ({ portaDaAplicacao: () => ({ fake: true }) }));

const { criarTarefaHandler, editarTarefaHandler } = await import(
  "@/app/api/v1/tasks/_handler"
);

const ORG = "aaaaaaaa-5951-4000-8000-00000000000a";
const OUTRA_ORG = "bbbbbbbb-5951-4000-8000-00000000000b";
const PESSOA = "cccccccc-5951-4000-8000-00000000000c";
const TAREFA = "eeeeeeee-5951-4000-8000-00000000000e";
const CONEXAO = "ffffffff-5951-4000-8000-00000000000f";
const TOKEN_FALSO = "token-de-tarefas-falso";

type Linha = Record<string, unknown>;

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: PESSOA, role: "agent" },
  via: "session",
  requestId: "req-5951",
};

function bancoAdmin(escopos: string[] = [ESCOPO_TAREFAS_GOOGLE]) {
  const vinculos: Linha[] = [];
  const conexoes: Linha[] = [
    {
      id: CONEXAO,
      organization_id: ORG,
      user_id: PESSOA,
      provider: "google_calendar",
      status: "healthy",
      oauth_access_token_encrypted: "\\x7b7b",
      scopes: escopos,
    },
    {
      id: "outra-conexao",
      organization_id: OUTRA_ORG,
      user_id: PESSOA,
      provider: "google_calendar",
      status: "healthy",
      oauth_access_token_encrypted: "\\x7b7b",
      scopes: escopos,
    },
  ];

  const cliente = {
    rpc: async (nome: string) => {
      if (nome !== "fn_decrypt_oauth") throw new Error(`rpc inesperada: ${nome}`);
      return { data: TOKEN_FALSO, error: null };
    },
    from: (tabela: string) => {
      if (tabela === "calendar_connections") {
        const filtros: [string, unknown][] = [];
        const cadeia: Record<string, unknown> = {};
        cadeia.select = () => cadeia;
        cadeia.eq = (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return cadeia;
        };
        cadeia.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve({
            data: conexoes.filter((l) => filtros.every(([c, v]) => l[c] === v)),
            error: null,
          }).then(ok, falha);
        return cadeia;
      }
      if (tabela === "crm_task_google_tasks") {
        const filtros: [string, unknown][] = [];
        let leitura = true;
        const cadeia: Record<string, unknown> = {};
        cadeia.select = () => {
          leitura = true;
          return cadeia;
        };
        cadeia.eq = (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return cadeia;
        };
        cadeia.maybeSingle = async () => ({
          data: leitura
            ? (vinculos.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null)
            : null,
          error: null,
        });
        cadeia.upsert = (linha: Linha) => {
          const anterior = vinculos.find((l) => l.organization_id === linha.organization_id && l.task_id === linha.task_id);
          if (anterior) Object.assign(anterior, linha);
          else vinculos.push({ ...linha });
          return Promise.resolve({ data: null, error: null });
        };
        return cadeia;
      }
      throw new Error(`tabela inesperada no admin: ${tabela}`);
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, vinculos };
}

function bancoDasTarefas() {
  const linhas: Linha[] = [];
  const estado = { inserts: 0, updates: 0 };

  function operacao(tipo: "select" | "insert" | "update", payload?: Linha) {
    const filtros: [string, unknown][] = [];
    const casam = () => linhas.filter((l) => filtros.every(([c, v]) => l[c] === v));
    const decorrer = (): Linha | null => {
      if (tipo === "insert") {
        estado.inserts += 1;
        const nova: Linha = {
          id: TAREFA,
          title: "Retornar ligação",
          description: null,
          due_date: null,
          priority: "medium",
          status: "pending",
          lead_id: null,
          contact_id: null,
          demanda_id: null,
          assigned_to: null,
          created_by: null,
          recurrence: null,
          recurrence_source_id: null,
          created_at: "2026-12-17T02:00:00.000Z",
          updated_at: "2026-12-17T02:00:00.000Z",
          lead: null,
          ...payload,
        };
        linhas.push(nova);
        return nova;
      }
      if (tipo === "update") {
        estado.updates += 1;
        const alvos = casam();
        for (const alvo of alvos) Object.assign(alvo, payload, { updated_at: "2026-12-17T02:05:00.000Z" });
        return alvos[0] ?? null;
      }
      return casam()[0] ?? null;
    };

    const cadeia: Record<string, unknown> = {};
    cadeia.select = () => cadeia;
    cadeia.eq = (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return cadeia;
    };
    cadeia.single = async () => {
      const linha = decorrer();
      return linha === null
        ? { data: null, error: { code: "PGRST116" } }
        : { data: linha, error: null };
    };
    cadeia.maybeSingle = async () => ({ data: decorrer(), error: null });
    return cadeia;
  }

  const cliente = {
    from: (tabela: string) => {
      if (tabela !== "crm_tasks") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        insert: (payload: Linha) => operacao("insert", payload),
        update: (payload: Linha) => operacao("update", payload),
        select: () => operacao("select"),
      };
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, linhas, estado };
}

interface Chamada {
  metodo: string;
  url: string;
  autorizacao: string | undefined;
  corpo: Record<string, unknown> | undefined;
}

function fetchFalso(opcoes: { falharPatchCom?: number; inicioDaSequencia?: number } = {}) {
  const chamadas: Chamada[] = [];
  let sequencia = opcoes.inicioDaSequencia ?? 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const metodo = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    chamadas.push({ metodo, url, autorizacao: headers.authorization, corpo });

    if (metodo === "PATCH" && opcoes.falharPatchCom !== undefined) {
      return new Response(JSON.stringify({ error: { code: 404 } }), { status: opcoes.falharPatchCom });
    }
    sequencia += 1;
    const id = metodo === "PATCH" ? new URL(url).pathname.split("/").pop()! : `google-${sequencia}`;
    return new Response(JSON.stringify({ id, ...corpo }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, chamadas };
}

const criacao = {
  title: "Retornar ligação",
  description: "Falar sobre a proposta",
  due_date: "2026-12-18T13:00:00.000Z",
  priority: "high" as const,
  status: "pending" as const,
  assigned_to: PESSOA,
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("#5951 — tarefa do CRM no Google Tasks", () => {
  it("⭐ criar a tarefa faz UM POST e grava o par em crm_task_google_tasks", async () => {
    const admin = bancoAdmin();
    const tarefas = bancoDasTarefas();
    const api = fetchFalso();
    ambiente.admin = admin.cliente;
    vi.stubGlobal("fetch", api.fetchImpl);

    const criada = await criarTarefaHandler(tarefas.cliente, ctx, criacao);

    expect(criada.task.title).toBe("Retornar ligação");
    expect(api.chamadas).toHaveLength(1);
    expect(api.chamadas[0]).toMatchObject({
      metodo: "POST",
      autorizacao: `Bearer ${TOKEN_FALSO}`,
      corpo: {
        title: "Retornar ligação",
        notes: "Falar sobre a proposta",
        due: "2026-12-18T13:00:00.000Z",
        status: "needsAction",
      },
    });
    expect(new URL(api.chamadas[0]!.url).pathname).toBe("/tasks/v1/lists/%40default/tasks");
    expect(admin.vinculos).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        task_id: TAREFA,
        connection_id: CONEXAO,
        task_list_id: "@default",
        google_task_id: "google-1",
      }),
    ]);
  });

  it("⭐ editar e concluir faz PATCH no MESMO id e reexecutar não faz outro POST", async () => {
    const admin = bancoAdmin();
    const tarefas = bancoDasTarefas();
    const api = fetchFalso();
    ambiente.admin = admin.cliente;
    vi.stubGlobal("fetch", api.fetchImpl);

    await criarTarefaHandler(tarefas.cliente, ctx, criacao);

    await editarTarefaHandler(tarefas.cliente, ctx, {
      id: TAREFA,
      title: "Retornar ligação — concluída",
      status: "done",
    });
    await editarTarefaHandler(tarefas.cliente, ctx, {
      id: TAREFA,
      title: "Retornar ligação — concluída",
      status: "done",
    });

    const posts = api.chamadas.filter((c) => c.metodo === "POST");
    const patches = api.chamadas.filter((c) => c.metodo === "PATCH");
    expect(posts).toHaveLength(1);
    expect(patches).toHaveLength(2);
    for (const patch of patches) {
      expect(new URL(patch.url).pathname).toBe("/tasks/v1/lists/%40default/tasks/google-1");
      expect(patch.corpo).toMatchObject({
        title: "Retornar ligação — concluída",
        status: "completed",
      });
    }
    expect(admin.vinculos).toHaveLength(1);
    expect(admin.vinculos[0]!.google_task_id).toBe("google-1");
  });

  it("tarefa apagada no Google (PATCH 404) é recriada e o par aponta para o id novo", async () => {
    const admin = bancoAdmin();
    const tarefas = bancoDasTarefas();
    const primeira = fetchFalso();
    ambiente.admin = admin.cliente;
    vi.stubGlobal("fetch", primeira.fetchImpl);
    await criarTarefaHandler(tarefas.cliente, ctx, criacao);

    const segunda = fetchFalso({ falharPatchCom: 404, inicioDaSequencia: 5 });
    vi.stubGlobal("fetch", segunda.fetchImpl);
    await editarTarefaHandler(tarefas.cliente, ctx, { id: TAREFA, title: "Depois do 404" });

    expect(segunda.chamadas.map((c) => c.metodo)).toEqual(["PATCH", "POST"]);
    expect(admin.vinculos).toHaveLength(1);
    expect(admin.vinculos[0]!.google_task_id).toBe("google-6");
  });

  it("conexão sem o escopo de tarefas não chama o Google e não grava vínculo", async () => {
    const admin = bancoAdmin([...ESCOPOS_OBRIGATORIOS]);
    const tarefas = bancoDasTarefas();
    const api = fetchFalso();
    ambiente.admin = admin.cliente;
    vi.stubGlobal("fetch", api.fetchImpl);

    const criada = await criarTarefaHandler(tarefas.cliente, ctx, criacao);

    expect(criada.task.title).toBe("Retornar ligação");
    expect(api.chamadas).toHaveLength(0);
    expect(admin.vinculos).toHaveLength(0);
  });

  it("falha do Google não derruba a criação já gravada no CRM", async () => {
    const admin = bancoAdmin();
    const tarefas = bancoDasTarefas();
    ambiente.admin = admin.cliente;
    vi.stubGlobal(
      "fetch",
      (async () => new Response("erro", { status: 500 })) as typeof fetch,
    );

    const criada = await criarTarefaHandler(tarefas.cliente, ctx, criacao);

    expect(criada.task.title).toBe("Retornar ligação");
    expect(tarefas.estado.inserts).toBe(1);
    expect(admin.vinculos).toHaveLength(0);
  });
});
