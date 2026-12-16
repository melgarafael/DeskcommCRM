/**
 * A ABA "TAREFAS" DA LIGAÇÃO (#6022) — o painel recebia o envelope como se
 * fosse a lista.
 *
 * ─── O defeito medido ───────────────────────────────────────────────────────
 *
 * `GET /api/v1/tasks?contact_id=…` responde `{ "data": { "tasks": [] } }`:
 * `ok()` embrulha em `{ data }` o `{ tasks }` que o `listarTarefasHandler`
 * devolve. O painel declarava `apiClient.get<{ data: Tarefa[] }>` e devolvia
 * `.data` no `queryFn`, então `tarefas` era o OBJETO `{ tasks: [] }`:
 * `tarefas.length === 0` dava `undefined === 0` (falso) e `tarefas.map(...)`
 * lançava `TypeError: tarefas.map is not a function` — com o contato SEM tarefa
 * nenhuma. O typecheck não via porque o genérico do `apiClient.get` é o que a
 * chamada declara: o tipo escrito à mão era a própria divergência.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 *  • o painel abre VAZIO com a resposta real da rota (o caso que quebrava);
 *  • abre com uma tarefa e com várias — vencida, de hoje e futura;
 *  • a busca é pelo contato e a tarefa de OUTRO contato não aparece;
 *  • erro HTTP da rota vira mensagem no painel, e o painel não quebra.
 *
 * O `useTasks` é o de verdade, com o `fetch` espionado e devolvendo o corpo no
 * formato da rota: um dublê do hook esconderia justamente a forma do envelope,
 * que é o defeito. O mesmo hook serve a tela de Tarefas, o painel da conversa e
 * o dossiê do negócio — a forma canônica é lida num lugar só.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
// A tela inteira do Cold Call mora no mesmo módulo; o painel não usa nada disto,
// mas o import do módulo usa (sessão de voz, guia, importador de planilha).
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", name: "Clínica", role: "admin" }),
  useUser: () => ({ id: "u", email: "u@x.com" }),
}));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall: vi.fn(), hangUp: vi.fn(), ultimoFim: null }),
}));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: undefined, refetch: vi.fn() }),
}));
// AS DUAS PORTAS DA MESMA ROTA. O `useTasks` fala por `fetch`; o painel, antes do
// conserto, falava por `apiClient.get`. As duas são semeadas com o corpo REAL da
// rota (`{ data: { tasks } }`), senão a reprodução de antes mediria só o dublê.
const { getEspiao } = vi.hoisted(() => ({ getEspiao: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: getEspiao, post: vi.fn(), patch: vi.fn() },
}));
vi.mock("./_guia", () => ({ GuiaDoColdCall: () => null, guiaJaVisto: () => true }));
vi.mock("@/app/app/kanban/_components/ImportarLeads", () => ({
  ImportarLeads: () => <button type="button">importar-falso</button>,
}));

import { TarefasDoContato } from "./_client";

interface Tarefa {
  id: string;
  title: string;
  due_date: string | null;
  status: string;
}

/** Vencida, de hoje e futura — os três casos de prazo que o painel desenha. */
const DO_CONTATO: Tarefa[] = [
  {
    id: "t-vencida",
    title: "Retornar a ligação de ontem",
    due_date: "2026-12-09T13:00:00Z",
    status: "pending",
  },
  {
    id: "t-hoje",
    title: "Confirmar o horário de hoje",
    due_date: "2026-12-11T18:00:00Z",
    status: "pending",
  },
  {
    id: "t-futura",
    title: "Mandar a proposta na segunda",
    due_date: "2026-12-20T12:00:00Z",
    status: "pending",
  },
];

const DO_OUTRO_CONTATO: Tarefa[] = [
  { id: "t-alheia-1", title: "Tarefa de outro contato", due_date: null, status: "pending" },
  {
    id: "t-alheia-2",
    title: "Outra tarefa alheia",
    due_date: "2026-12-12T12:00:00Z",
    status: "pending",
  },
];

/** O mesmo recorte que a rota faz: devolve as tarefas do `contact_id` pedido. */
let banco: Record<string, Tarefa[]> = {};

/** O corpo da rota, cru: `ok()` embrulha `{ tasks }` em `{ data }`. */
const corpoDaRota = (caminho: string) => {
  const contato = new URL(caminho, "http://localhost").searchParams.get("contact_id");
  return { data: { tasks: banco[contato ?? ""] ?? [] } };
};

const fetchEspiao = vi.fn(async (url: string) => {
  return new Response(JSON.stringify(corpoDaRota(String(url))), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

/** As buscas de tarefa pelas DUAS portas — a de hoje (`fetch`) e a de antes. */
const buscasDeTarefas = () =>
  [
    ...fetchEspiao.mock.calls.map(([url]) => String(url)),
    ...getEspiao.mock.calls.map(([url]) => String(url)),
  ].filter((url) => url.startsWith("/api/v1/tasks"));

function Envolve({ children }: { children: ReactNode }) {
  // Um cliente por montagem: a chave `crm_tasks` é compartilhada entre os casos e
  // um cliente de módulo faria o segundo teste ler o cache do primeiro.
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fetchEspiao.mockClear();
  getEspiao.mockReset();
  getEspiao.mockImplementation(async (caminho: string) => corpoDaRota(caminho));
  vi.stubGlobal("fetch", fetchEspiao);
  banco = { "c-1": DO_CONTATO, "c-2": DO_OUTRO_CONTATO };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("#6022 — a aba Tarefas do Cold Call lê a lista de `data.tasks`", () => {
  it("⭐ contato sem tarefa: o painel abre vazio em vez de estourar o `.map`", async () => {
    banco = { "c-1": [], "c-2": DO_OUTRO_CONTATO };
    render(<TarefasDoContato contatoId="c-1" />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByText("Ainda não há tarefas")).toBeTruthy());
    // Espera a resposta da rota CHEGAR: no código de antes era aí que o painel
    // estourava (`tarefas.map is not a function`) e o componente saía da árvore.
    await waitFor(() => expect(buscasDeTarefas()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("Ainda não há tarefas")).toBeTruthy();
    // O caso do relato: a resposta é `{ data: { tasks: [] } }` e o painel segue de pé.
    expect(screen.getByTestId("tarefas-do-contato")).toBeTruthy();
    expect(screen.queryByTestId("tarefas-erro")).toBeNull();
    // A busca é a do painel: uma, filtrada pelo contato.
    expect(buscasDeTarefas()).toEqual(["/api/v1/tasks?contact_id=c-1"]);
  });

  it("com UMA tarefa, mostra o título dela", async () => {
    banco = { "c-1": [DO_CONTATO[1]!], "c-2": DO_OUTRO_CONTATO };
    render(<TarefasDoContato contatoId="c-1" />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByText("Confirmar o horário de hoje")).toBeTruthy());
    expect(screen.queryByText("Ainda não há tarefas")).toBeNull();
    expect(within(screen.getByTestId("tarefas-do-contato")).getAllByRole("listitem")).toHaveLength(
      1,
    );
  });

  it("⭐ com VÁRIAS tarefas — vencida, hoje e futura — desenha as três, cada uma com o seu prazo", async () => {
    render(<TarefasDoContato contatoId="c-1" />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByText("Retornar a ligação de ontem")).toBeTruthy());
    const painel = screen.getByTestId("tarefas-do-contato");
    const itens = within(painel).getAllByRole("listitem");
    expect(itens).toHaveLength(3);
    expect(itens.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Retornar a ligação de ontem"),
      expect.stringContaining("Confirmar o horário de hoje"),
      expect.stringContaining("Mandar a proposta na segunda"),
    ]);
    // Cada linha com `due_date` ganhou o parágrafo formatado — a lista não é só
    // o título: o prazo continua aparecendo como antes.
    for (const item of itens) expect(item.querySelectorAll("p")).toHaveLength(1);
  });

  it("⭐ tarefa de OUTRO contato não aparece: a busca é `contact_id` e o painel desenha só o que voltou", async () => {
    render(<TarefasDoContato contatoId="c-1" />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByText("Confirmar o horário de hoje")).toBeTruthy());
    expect(buscasDeTarefas()).toEqual(["/api/v1/tasks?contact_id=c-1"]);
    expect(screen.queryByText("Tarefa de outro contato")).toBeNull();
    expect(screen.queryByText("Outra tarefa alheia")).toBeNull();
  });

  it("⭐ erro HTTP da rota: mensagem no painel e o painel continua montado", async () => {
    const recusa = new Response(
      JSON.stringify({ error: { code: "internal_error", message: "Erro ao listar as tarefas." } }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
    fetchEspiao.mockResolvedValueOnce(recusa as never);
    getEspiao.mockRejectedValueOnce(new Error("Erro ao listar as tarefas."));
    render(<TarefasDoContato contatoId="c-1" />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByTestId("tarefas-erro")).toBeTruthy());
    expect(screen.getByText("Não foi possível carregar as tarefas.")).toBeTruthy();
    expect(screen.getByText("Tarefas")).toBeTruthy();
    expect(screen.queryByText("Ainda não há tarefas")).toBeNull();
    // Sem lista e sem exceção: o painel não derruba a ligação.
    expect(
      within(screen.getByTestId("tarefas-do-contato")).queryAllByRole("listitem"),
    ).toHaveLength(0);
  });

  it("sem contato na ligação, não busca nada e abre vazio", async () => {
    render(<TarefasDoContato contatoId={null} />, { wrapper: Envolve });

    await waitFor(() => expect(screen.getByText("Ainda não há tarefas")).toBeTruthy());
    expect(fetchEspiao).not.toHaveBeenCalled();
  });
});
