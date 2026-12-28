/**
 * Tarefas › Planos: salvar com a lista AINDA NÃO lida apagava os outros planos.
 *
 * O PATCH de `settings/task-plans` substitui `settings.task_plans` INTEIRO — a
 * tela manda a lista completa. Enquanto o GET carregava, ou depois de ele
 * falhar, a tela montava essa lista a partir de `q.data?.planos ?? []`: o `[]`
 * fingia "não há planos", e salvar um plano novo gravava SÓ ele. Os demais
 * sumiam do banco sem aviso.
 *
 * A guarda mora no cliente porque o servidor não tem como distinguir "apaguei
 * o último plano" (uso legítimo) de "a tela não sabia que havia outros".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));

import { apiClient } from "@/lib/api/client";
import { PlanosDeTarefa } from "@/app/app/tasks/planos/_client";

function plano(id: string, nome: string) {
  return {
    id,
    nome,
    descricao: null,
    passos: [
      {
        ordem: 1,
        titulo: "Ligar",
        descricao: null,
        vence_em_dias: 1,
        prioridade: "medium" as const,
        atribuir_a: "dono_do_lead" as const,
      },
    ],
  };
}

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <PlanosDeTarefa />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.patch).mockReset();
  vi.mocked(apiClient.patch).mockResolvedValue({ data: { planos: [] } } as never);
});
afterEach(() => cleanup());

describe("Tarefas › Planos não grava uma lista que a tela não leu", () => {
  it("com a leitura falhando, não deixa criar plano — e avisa em vez de dizer 'nenhum plano'", async () => {
    vi.mocked(apiClient.get).mockRejectedValue(new Error("falha de rede"));
    montar();

    await screen.findByText(/Não foi possível carregar os planos/);
    expect(screen.queryByText("Nenhum plano cadastrado ainda.")).toBeNull();

    const novo = screen.getByRole("button", { name: "Novo plano" });
    expect(novo).toBeDisabled();

    // Mesmo se o clique chegar, nada é enviado.
    fireEvent.click(novo);
    expect(screen.queryByLabelText("Nome do plano")).toBeNull();
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it("com a leitura ainda em curso, 'Novo plano' fica desativado", async () => {
    vi.mocked(apiClient.get).mockReturnValue(new Promise(() => undefined) as never);
    montar();

    expect(screen.getByRole("button", { name: "Novo plano" })).toBeDisabled();
  });

  it("controle: com a lista lida, excluir um plano preserva o outro", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { planos: [plano("a", "Plano A"), plano("b", "Plano B")] },
    } as never);
    montar();

    await screen.findByText("Plano A");
    expect(screen.getByRole("button", { name: "Novo plano" })).toBeEnabled();

    fireEvent.click(screen.getAllByRole("button", { name: "Excluir" })[0]!);
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    const [, corpo] = vi.mocked(apiClient.patch).mock.calls[0]!;
    expect((corpo as { planos: Array<{ id: string }> }).planos.map((p) => p.id)).toEqual(["b"]);
  });
});

it("prevents a competing replacement while deleting and unlocks after rejection", async () => {
  const plans = [plano("a", "Plano A"), plano("b", "Plano B")];
  vi.mocked(apiClient.get).mockResolvedValue({ data: { planos: plans } } as never);
  let reject!: (error: Error) => void;
  vi.mocked(apiClient.patch).mockReturnValueOnce(
    new Promise<never>((_, fail) => {
      reject = fail;
    }),
  );
  montar();
  await screen.findByText("Plano A");
  const [first, second] = screen.getAllByRole("button", { name: "Excluir" });
  fireEvent.click(first!);
  await waitFor(() => expect(second).toBeDisabled());
  expect(screen.getByRole("button", { name: "Novo plano" })).toBeDisabled();
  expect(screen.getAllByRole("button", { name: "Editar" })[0]).toBeDisabled();
  fireEvent.click(second!);
  expect(apiClient.patch).toHaveBeenCalledTimes(1);

  reject(new Error("Save failed"));
  await screen.findByRole("alert");
  await waitFor(() => expect(second).toBeEnabled());
  expect(screen.getByText("Plano A")).toBeInTheDocument();
});

it("uses the confirmed list for the next deletion even while the refresh is pending", async () => {
  const a = plano("a", "Plano A");
  const b = plano("b", "Plano B");
  const c = plano("c", "Plano C");
  vi.mocked(apiClient.get)
    .mockResolvedValueOnce({ data: { planos: [a, b, c] } } as never)
    .mockResolvedValueOnce({ data: { planos: [a, b, c] } } as never)
    .mockReturnValueOnce(new Promise(() => undefined) as never)
    .mockResolvedValueOnce({ data: { planos: [b, c] } } as never);
  vi.mocked(apiClient.patch).mockResolvedValueOnce({ data: { planos: [b, c] } } as never);
  montar();
  await screen.findByText("Plano A");
  fireEvent.click(screen.getAllByRole("button", { name: "Excluir" })[0]!);
  await waitFor(() => expect(screen.queryByText("Plano A")).toBeNull());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Excluir" })[0]).toBeEnabled());
  fireEvent.click(screen.getAllByRole("button", { name: "Excluir" })[0]!);
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(2));
  expect(vi.mocked(apiClient.patch).mock.calls[1]?.[1]).toEqual({ planos: [c] });
});

describe("Tarefas › Planos preserva o que outra pessoa gravou com a tela aberta", () => {
  let noServidor: ReturnType<typeof plano>[];

  beforeEach(() => {
    noServidor = [plano("a", "Plano A"), plano("b", "Plano B")];
    vi.mocked(apiClient.get).mockImplementation(
      async (url) =>
        ({
          data: url.includes("task-plans") ? { planos: structuredClone(noServidor) } : [],
        }) as never,
    );
    vi.mocked(apiClient.patch).mockImplementation(async (_url, corpo) => {
      noServidor = structuredClone((corpo as { planos: typeof noServidor }).planos);
      return { data: { planos: structuredClone(noServidor) } } as never;
    });
  });

  const nomes = () => noServidor.map((p) => p.nome);

  function preencherESalvar(nome: string) {
    fireEvent.change(screen.getByLabelText("Nome do plano"), { target: { value: nome } });
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Ligar" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar plano" }));
  }

  it("excluir um plano mantém o que foi criado e o que foi renomeado por outra pessoa", async () => {
    montar();
    await screen.findByText("Plano A");
    noServidor = [plano("a", "Plano A"), plano("b", "Plano B novo"), plano("j", "Plano do João")];

    fireEvent.click(screen.getAllByRole("button", { name: "Excluir" })[0]!);

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    expect(nomes()).toEqual(["Plano B novo", "Plano do João"]);
  });

  it("editar um plano muda só ele", async () => {
    montar();
    await screen.findByText("Plano A");
    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]!);
    noServidor = [plano("a", "Plano A"), plano("b", "Plano B novo"), plano("j", "Plano do João")];

    preencherESalvar("Plano A mudado");

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    expect(nomes()).toEqual(["Plano A mudado", "Plano B novo", "Plano do João"]);
  });

  it("criar um plano o acrescenta à lista atual do servidor", async () => {
    montar();
    await screen.findByText("Plano A");
    fireEvent.click(screen.getByRole("button", { name: "Novo plano" }));
    noServidor = [...noServidor, plano("j", "Plano do João")];

    preencherESalvar("Plano da Ana");

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    expect(nomes()).toEqual(["Plano A", "Plano B", "Plano do João", "Plano da Ana"]);
  });

  it("salvar de novo um plano novo cuja resposta se perdeu não o duplica", async () => {
    vi.mocked(apiClient.patch).mockImplementationOnce(async (_url, corpo) => {
      noServidor = structuredClone((corpo as { planos: typeof noServidor }).planos);
      throw new Error("resposta perdida");
    });
    montar();
    await screen.findByText("Plano A");
    fireEvent.click(screen.getByRole("button", { name: "Novo plano" }));
    preencherESalvar("Plano da Ana");
    await screen.findByText("resposta perdida");

    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar plano" })).toBeEnabled());
    preencherESalvar("Plano da Ana");

    await waitFor(() => expect(screen.queryByLabelText("Nome do plano")).toBeNull());
    expect(nomes()).toEqual(["Plano A", "Plano B", "Plano da Ana"]);
  });

  it("editar um plano excluído por outra pessoa avisa e não grava, nem na segunda tentativa", async () => {
    montar();
    await screen.findByText("Plano A");
    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]!);
    noServidor = [plano("b", "Plano B")];

    for (let tentativa = 0; tentativa < 2; tentativa++) {
      preencherESalvar("Plano A mudado");
      await screen.findByText("Este plano foi excluído enquanto você editava. Nada foi salvo.");
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Salvar plano" })).toBeEnabled(),
      );
    }

    expect(apiClient.patch).not.toHaveBeenCalled();
    expect(nomes()).toEqual(["Plano B"]);
    expect(screen.queryByText("Plano A")).toBeNull();
    expect(screen.getByLabelText("Nome do plano")).toHaveValue("Plano A mudado");
  });

  it("sem conseguir reler a lista, nada é gravado e a tela mostra o erro", async () => {
    montar();
    await screen.findByText("Plano A");
    vi.mocked(apiClient.get).mockRejectedValue(new Error("falha de rede"));

    fireEvent.click(screen.getAllByRole("button", { name: "Excluir" })[0]!);

    await screen.findByText("falha de rede");
    expect(apiClient.patch).not.toHaveBeenCalled();
    expect(nomes()).toEqual(["Plano A", "Plano B"]);
  });
});
