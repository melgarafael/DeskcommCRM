/**
 * #7148 — no editor do roteador, o nome de cada campo da intenção precisa
 * estar ligado ao campo daquela linha. Sem `htmlFor`/`id`, `getByLabelText`
 * não acha o Input nem o Textarea, clicar no nome não leva o cursor, e o
 * leitor de tela não anuncia qual campo é qual.
 *
 * A tela monta uma `IntentRow` por intenção, então o caso usa duas linhas
 * com valores distintos: o nome da segunda não pode apontar para o campo da
 * primeira.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const { getMock, putMock, authMock, flowsMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  authMock: vi.fn(),
  flowsMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => authMock(),
  usePermission: () => true,
  usePaisDaOrgAtiva: () => "BR",
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/followup/useFollowupFlows", () => ({ useFollowupFlows: flowsMock }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: getMock, post: vi.fn(), put: putMock, patch: vi.fn(), delete: vi.fn() },
}));

import { makeQueryClient } from "@/lib/query/client";
import { RouterEditorClient } from "@/app/app/ai/routers/[id]/_client";

const ROTEADOR = {
  id: "r1",
  name: "Roteador",
  channel_session_id: "s1",
  is_active: true,
  config: {},
  fallback_agent_id: null,
  passagem_ao_cliente: null,
};

const INTENCOES = [
  {
    id: "m1",
    agent_id: "a1",
    intent_name: "financiamento",
    intent_description: "quer financiar",
    examples: [],
    position: 0,
    flow_pointer_id: null,
    pipeline_id: "p1",
    stage_id: "e1",
  },
  {
    id: "m2",
    agent_id: "a1",
    intent_name: "agendamento",
    intent_description: "quer marcar horário",
    examples: [],
    position: 1,
    flow_pointer_id: null,
    pipeline_id: "p1",
    stage_id: "e1",
  },
];

function respostasDaApi() {
  getMock.mockImplementation(async (url: string) => {
    if (url === "/api/v1/ai/routers/r1") {
      return { data: { router: ROTEADOR, members: INTENCOES } };
    }
    if (url === "/api/v1/pipelines") {
      return { data: [{ id: "p1", name: "Funil Vendas" }] };
    }
    if (url === "/api/v1/pipelines/p1/board") {
      return { data: { stages: [{ id: "e1", name: "Prospecção" }] } };
    }
    return { data: null };
  });
  putMock.mockResolvedValue({ data: { count: 1 } });
}

function renderEditor() {
  const client = makeQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <RouterEditorClient
        routerId="r1"
        initialState={{ router: ROTEADOR, members: INTENCOES }}
        agents={[{ id: "a1", name: "Agente" }]}
        channelSessions={[]}
        classifierModels={[]}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getMock.mockReset();
  putMock.mockReset();
  respostasDaApi();
  authMock.mockReturnValue({ activeOrg: { modulos_ligados: [] } });
  flowsMock.mockReturnValue({ data: undefined });
});

afterEach(cleanup);

describe("rótulos dos campos da intenção no editor do roteador (#7148)", () => {
  it("cada linha liga o nome ao próprio campo, com o valor daquela intenção", async () => {
    renderEditor();

    const nomes = await screen.findAllByLabelText("Nome da intenção");
    const descricoes = screen.getAllByLabelText("Quando escolher esta intenção");

    expect(nomes).toHaveLength(2);
    expect(descricoes).toHaveLength(2);
    expect(nomes.map((campo) => (campo as HTMLInputElement).value)).toEqual([
      "financiamento",
      "agendamento",
    ]);
    expect(descricoes.map((campo) => (campo as HTMLTextAreaElement).value)).toEqual([
      "quer financiar",
      "quer marcar horário",
    ]);

    expect(nomes[0]).not.toBe(nomes[1]);
    expect(descricoes[0]).not.toBe(descricoes[1]);
    expect((nomes[0] as HTMLInputElement).id).not.toBe((nomes[1] as HTMLInputElement).id);
    expect((descricoes[0] as HTMLTextAreaElement).id).not.toBe(
      (descricoes[1] as HTMLTextAreaElement).id,
    );
  });

  it("clicar no nome da segunda intenção foca o campo daquela linha", async () => {
    renderEditor();

    const nomes = await screen.findAllByLabelText("Nome da intenção");
    const rotulos = screen.getAllByText("Nome da intenção");
    await userEvent.click(rotulos[1]!);
    expect(nomes[1]).toHaveFocus();
    expect(nomes[0]).not.toHaveFocus();
  });
});
