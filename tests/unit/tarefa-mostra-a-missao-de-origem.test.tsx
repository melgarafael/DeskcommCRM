import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/tasks/route";
import { ListaDeTarefas } from "@/app/app/tasks/_components/ListaDeTarefas";
import { TarefasClient } from "@/app/app/tasks/_components/TarefasClient";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import type { Role } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { anexarMissao } from "@/lib/trabalhadores/missao-da-tarefa";
import type { Tarefa } from "@/lib/tarefas/tipos";

/** Quem recebe o caminho de volta à missão. O que ele lê do banco é medido em `trabalhadores-ciclo.test.ts`. */

vi.mock("@/lib/api/auth-dual", () => ({ resolveAuthDual: vi.fn(), tetoDeEscritaDoToken: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/trabalhadores/missao-da-tarefa", () => ({
  anexarMissao: vi.fn(async (_db: unknown, _org: string, tarefas: object[]) => tarefas.map((t) => ({ ...t, missao_id: "missao-1" }))),
}));
vi.mock("@/app/api/v1/tasks/_handler", () => ({
  LIMITE_MAXIMO_DA_LISTA: 500, criarTarefaHandler: vi.fn(), listarTarefasHandler: vi.fn(async () => ({ tasks: [{ id: "t-1" }] })),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => traduzir(texto, "es") }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "es" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "u-eu" }) }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/actions/settings/definirFiltroDasTarefas", () => ({ definirFiltroDasTarefas: vi.fn() }));

const entrar = (via: "session" | "token", papel: Role) =>
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true, via, organizationId: "org-1", supabase: {}, actor: { type: via === "session" ? "user" : "api_token", id: "x" },
    ...(via === "session" ? { papelDaSessao: papel } : { papelDoToken: papel, apiTokenId: "x", scopes: ["mcp:read"] }),
  } as never);
const listar = async (busca = "?com_missao=true") =>
  ((await (await GET(new NextRequest(`http://localhost/api/v1/tasks${busca}`))).json()) as { data: { tasks: unknown[] } }).data.tasks;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("a leitura de tarefas", () => {
  it.each(["manager", "admin"] as const)("devolve a missão de origem ao papel %s, que pode abri-la", async (papel) => {
    entrar("session", papel);
    expect(await listar()).toEqual([{ id: "t-1", missao_id: "missao-1" }]);
    expect(anexarMissao).toHaveBeenCalledWith(expect.anything(), "org-1", [{ id: "t-1" }]);
  });

  it.each([["session", "agent"], ["session", "viewer"], ["token", "admin"]] as const)("por %s com o papel %s, sai como sempre", async (via, papel) => {
    entrar(via, papel);
    expect(await listar()).toEqual([{ id: "t-1" }]);
    expect(anexarMissao).not.toHaveBeenCalled();
  });

  it("sem pedir o vínculo, nada é lido a mais", async () => {
    entrar("session", "admin");
    expect(await listar("")).toEqual([{ id: "t-1" }]);
    expect(anexarMissao).not.toHaveBeenCalled();
  });
});

it("a lista leva à missão só na tarefa que tem uma", () => {
  const tarefa = (id: string, extra: Partial<Tarefa> = {}) =>
    ({ id, title: `Tarea ${id}`, description: null, due_date: null, priority: "medium", status: "pending", assigned_to: null, ...extra }) as Tarefa;
  const nada = async () => undefined;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ListaDeTarefas tarefas={[tarefa("a", { missao_id: "missao-1" }), tarefa("b")]} podeEditar aoAlternarConcluida={nada} aoEditar={() => undefined} aoApagar={nada} />
    </QueryClientProvider>,
  );
  expect(screen.getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
    ["Ver la misión de origen", "/app/trabalhadores/tarefas/missao-1"],
  ]);
});

it.each([[true, true], [undefined, false]])("a tela com verMissoes=%s pede o vínculo: %s", async (verMissoes, pede) => {
  const busca = vi.fn(async (_url: string) => Response.json({ data: { tasks: [] } }));
  vi.stubGlobal("fetch", busca);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TarefasClient podeEditar filtroInicial="todos" verMissoes={verMissoes} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(busca.mock.calls.map(([url]) => String(url)).filter((u) => u.includes("/api/v1/tasks"))).not.toEqual([]));
  const tarefas = busca.mock.calls.map(([url]) => String(url)).filter((u) => u.includes("/api/v1/tasks"));
  expect(tarefas.every((u) => u.includes("com_missao=true") === pede)).toBe(true);
});
