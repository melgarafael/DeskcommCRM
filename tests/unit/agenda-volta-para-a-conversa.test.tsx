/**
 * Quem abre a marcação por uma conversa ("Marcar compromisso"), marca e fecha o
 * painel volta para a conversa. Quem desiste, ou abre pela própria Agenda, fica
 * nela.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AgendaClient } from "@/app/app/agenda/_client";

const CONVERSA = "11111111-1111-4111-8111-111111111111";

// A tela pergunta a largura da janela num efeito (no celular a visão padrão é a
// do dia) e o ambiente de teste não traz `matchMedia`.
beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
});

const substituir = vi.hoisted(() => vi.fn());
let consulta = "";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: substituir,
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(consulta),
  usePathname: () => "/app/agenda",
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => true,
  useAuth: () => ({ user: { id: "u1" }, activeOrg: { id: "o1", role: "agent" } }),
  // `NewContactDialog` (dentro da entrada da agenda) lê a organização ativa para
  // saber o país do formulário. Sem este export o render inteiro cai no mock e
  // NADA da lista aparece — o teste mediria a queda, não o título.
  useActiveOrg: () => ({
    id: "o1",
    orgId: "o1",
    country: "BR",
    timezone: "America/Sao_Paulo",
    role: "agent",
  }),
}));

const traduzir = Object.assign((texto: string) => texto, { t: (texto: string) => texto });
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => traduzir }));

vi.mock("@/hooks/i18n/useLocaleDeData", async () => {
  const { ptBR } = await import("date-fns/locale");
  return { useLocaleDeData: () => ptBR, useTagDeIdioma: () => "pt-BR" };
});

/**
 * A FRONTEIRA COM A REDE. O `title` que interessa é o que SAI da tela — guardar
 * os argumentos é a única forma de asseverar isto sem rota nem servidor.
 */
vi.mock("@/hooks/agenda/useMarcarAgendamento", () => ({
  useMarcarAgendamento: () => ({ mutateAsync: async () => ({ data: { id: "novo-1" } }), isPending: false }),
}));

vi.mock("@/hooks/agenda/useRemarcarAgendamento", () => ({
  useRemarcarAgendamento: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelarAgendamento: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRegistrarDesfecho: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

/** Quarta 16/09 tem dois horários publicados; o resto do mês não. */
vi.mock("@/hooks/agenda/useHorariosLivres", () => ({
  useHorariosLivres: () => ({
    data: {
      slots: [{ inicio: "2026-09-16T13:00:00.000Z" }, { inicio: "2026-09-16T14:00:00.000Z" }],
      fuso_da_regra: "America/Sao_Paulo",
      publicou_horarios: true,
    },
    isError: false,
    isLoading: false,
  }),
}));

/**
 * `data: undefined` de propósito: `_client.tsx` faz
 * `agendamentosVivos ?? (naJanelaDoServidor ? agendamentosIniciais : [])` — um
 * array vazio aqui APAGARIA a semente, e o caso do título na tela mediria a
 * ausência que o mock criou. Sem resposta, a primeira pintura manda.
 */
vi.mock("@/hooks/agenda/useAgendamentos", () => ({
  useAgendamentos: () => ({ data: undefined, isError: false, isLoading: false }),
}));

vi.mock("@/hooks/agenda/usePessoasDaAgenda", () => ({
  usePessoasDaAgenda: () => ({ data: [], isError: false, isLoading: false }),
}));

vi.mock("@/lib/agenda/vinculo-da-marcacao", () => ({
  useVinculoDaMarcacao: () => ({
    vinculo: { contact: null, conversation: null },
    registrarRota: vi.fn(() => false),
    reiniciar: vi.fn(),
    escolher: vi.fn(),
    escolherVinculo: vi.fn(),
  }),
}));

const TIPO = {
  id: "tipo-1",
  nome: "Consulta",
  duracaoMin: 30,
  donoId: null,
  localKind: null,
  localDetalhes: null,
};

function montar(agendamentos: Array<Record<string, unknown>> = []) {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={cliente}>
      <AgendaClient
        fusoDaAgenda="America/Sao_Paulo"
        fusoDeApresentacao="America/Sao_Paulo"
        hojeNaOrganizacao="2026-09-16"
        usuarioId="u-atendente"
        googleConfigurado={false}
        faltaNoGoogle={[]}
        tiposIniciais={[TIPO]}
        agendamentosIniciais={agendamentos as never}
        podeMarcar
      />
    </QueryClientProvider>,
  );
}

function fechar() {
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
}

beforeEach(() => {
  substituir.mockClear();
  consulta = "";
  // Só `Date`, para o dia 16/09 não ser passado.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-16T11:00:00.000Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Marca no horário publicado de 16/09 e espera o painel registrar o sucesso. */
async function marcar() {
  fireEvent.click(screen.getByTestId("novo-agendamento"));
  fireEvent.click(screen.getByTestId("dia-2026-09-16"));
  fireEvent.click(screen.getByTestId("horario-10:00"));
  await act(async () => {
    fireEvent.click(screen.getByTestId("confirmar-marcacao"));
  });
}

describe("fechar o painel de marcação", () => {
  it("marcou pela conversa e fechou: volta para a conversa", async () => {
    consulta = `conversa=${CONVERSA}`;
    montar();
    await marcar();
    fechar();
    expect(substituir).toHaveBeenCalledWith(`/app/inbox/${CONVERSA}`);
  });

  it("aberto pela conversa e fechado sem marcar: fica na Agenda", () => {
    consulta = `conversa=${CONVERSA}`;
    montar();
    fireEvent.click(screen.getByTestId("novo-agendamento"));
    fechar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(substituir).not.toHaveBeenCalled();
  });

  it("marcou pela própria Agenda: fica nela", async () => {
    montar();
    await marcar();
    fechar();
    expect(substituir).not.toHaveBeenCalled();
  });

  it("depois de \"Ver na agenda\", abrir de novo e fechar SEM marcar: fica na Agenda", async () => {
    consulta = `conversa=${CONVERSA}`;
    montar();
    await marcar();
    fireEvent.click(screen.getByTestId("ver-na-agenda"));
    fireEvent.click(screen.getByTestId("novo-agendamento"));
    fechar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(substituir).not.toHaveBeenCalled();
  });

  it("`conversa` que não é um id não vira endereço", async () => {
    consulta = "conversa=../settings";
    montar();
    await marcar();
    fechar();
    expect(substituir).not.toHaveBeenCalled();
  });
});
