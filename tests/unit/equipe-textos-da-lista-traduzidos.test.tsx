/**
 * EQUIPE › ATENDENTES: "MODO", A COLUNA "STATUS" E O AVISO DE ERRO DA LISTA
 * SEGUEM O IDIOMA (#4753).
 *
 * Três textos estavam escritos direto no JSX, em português: o rótulo "Modo" do
 * cartão de roteamento, o cabeçalho "Status" da tabela de atendentes e o aviso
 * "Erro ao carregar atendentes." quando a lista não carrega. O dicionário já
 * tinha as três frases; faltava o `t()`.
 *
 * Em espanhol "Modo" continua "Modo", então ver a palavra na tela não prova
 * nada sozinho: o caso confere também que o rótulo passou pelo dicionário. O
 * controle em português fica junto: as frases de antes não podem mudar.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { AttendantsClient, RoutingCard } from "@/app/app/team/_components/AttendantsClient";
import type * as ModuloAtendentes from "@/hooks/team/useAttendants";
import type { AttendantAvailability } from "@/hooks/team/useAttendants";
import type * as ModuloSetores from "@/hooks/team/useSectors";
import type * as ModuloDicionario from "@/lib/i18n/dicionario";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/lib/i18n/dicionario", async (original) => {
  const real = await original<typeof ModuloDicionario>();
  return { ...real, traduzir: vi.fn(real.traduzir) };
});

const lista = vi.hoisted(() => ({
  estado: { data: undefined, isLoading: false, isError: false } as {
    data: { data: AttendantAvailability[] } | undefined;
    isLoading: boolean;
    isError: boolean;
  },
}));

vi.mock("@/hooks/team/useAttendants", async (original) => ({
  ...(await original<typeof ModuloAtendentes>()),
  useAttendants: () => lista.estado,
  useUpdateAvailability: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useRoutingConfig: () => ({
    data: { data: { mode: "round_robin", max_retries: 3, backoff_seconds: 30 } },
    isLoading: false,
    isError: false,
  }),
  useUpdateRouting: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/team/useSectors", async (original) => ({
  ...(await original<typeof ModuloSetores>()),
  useSectors: () => ({ data: undefined }),
  useAssignSector: () => ({ mutate: vi.fn(), isPending: false }),
}));

const FUSO = "America/Sao_Paulo";
const USER_ID = "11111111-1111-4111-8111-111111111111";

const disponibilidade: AttendantAvailability = {
  user_id: USER_ID,
  role: "agent",
  name: "Ana",
  email: "ana@exemplo.com.br",
  is_available: true,
  capacity: 5,
  schedule: { timezone: FUSO, windows: [{ dow: 1, start: "08:00", end: "12:00" }] },
  updated_at: "2026-10-01T12:00:00.000Z",
  current_load: 0,
  last_heartbeat_at: null,
  present: false,
  sector_ids: [],
};

function noIdioma(locale: "pt-BR" | "es", children: React.ReactElement) {
  return render(createElement(IdiomaProvider, { locale, children }));
}

function atendentes(locale: "pt-BR" | "es", estado: "lista" | "erro") {
  lista.estado =
    estado === "erro"
      ? { data: undefined, isLoading: false, isError: true }
      : { data: { data: [disponibilidade] }, isLoading: false, isError: false };
  return noIdioma(
    locale,
    <AttendantsClient canManage organizationTimezone={FUSO} setoresLigado={false} />,
  );
}

afterEach(() => {
  cleanup();
  vi.mocked(traduzir).mockClear();
});

describe("Equipe › Atendentes: textos da lista no idioma da tela", () => {
  it("em espanhol, o rótulo Modo do cartão de roteamento passa pelo dicionário", () => {
    noIdioma("es", <RoutingCard canManage />);
    expect(screen.getByText("Modo", { selector: "label" })).toBeInTheDocument();
    expect(traduzir).toHaveBeenCalledWith("Modo", "es");
  });

  it("em espanhol, a coluna Status da tabela aparece como Estado", () => {
    atendentes("es", "lista");
    expect(screen.getByRole("columnheader", { name: "Estado" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  });

  it("em espanhol, o aviso de erro da lista aparece traduzido", () => {
    atendentes("es", "erro");
    expect(screen.getByText("Error al cargar asesores.")).toBeInTheDocument();
    expect(screen.queryByText("Erro ao carregar atendentes.")).toBeNull();
  });

  it("em português, os três textos seguem os de antes", () => {
    noIdioma("pt-BR", <RoutingCard canManage />);
    expect(screen.getByText("Modo", { selector: "label" })).toBeInTheDocument();
    cleanup();
    atendentes("pt-BR", "lista");
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeInTheDocument();
    cleanup();
    atendentes("pt-BR", "erro");
    expect(screen.getByText("Erro ao carregar atendentes.")).toBeInTheDocument();
  });
});
