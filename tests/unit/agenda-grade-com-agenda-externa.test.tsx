import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import { AgendaInterativa } from "@/components/agenda/AgendaInterativa";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { FEEGOW_AGENDA_PATH } from "@/lib/agenda/agenda-externa";

vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const DIA = "2026-11-18";
const fetchFicticio = vi.fn<typeof fetch>();

function responderComVagas() {
  return Response.json({
    data: {
      slots: [{ inicio: `${DIA}T10:00:00Z`, fim: `${DIA}T10:30:00Z` }],
      fuso_da_regra: "UTC",
      publicou_horarios: true,
      fuso_suposto: false,
    },
  });
}

function responderComErro(status: number, code: string) {
  fetchFicticio.mockImplementation(async () =>
    Response.json({ error: { code, message: "Resposta fictícia" } }, { status }),
  );
}

async function montar(props: Partial<ComponentProps<typeof AgendaInterativa>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <AgendaInterativa
          visao="dia"
          ancora={new Date(`${DIA}T12:00:00`)}
          agora={new Date(`${DIA}T08:00:00Z`)}
          fuso="UTC"
          pessoas={[{ id: "profissional-ficticio", nome: "Profissional fictício", trilha: 1 }]}
          agendamentos={[]}
          recorte={{ de: `${DIA}T00:00:00Z`, ate: `${DIA}T23:59:59Z` }}
          tipos={[{ id: "tipo-ficticio", nome: "Consulta", duracaoMin: 30 }]}
          tipo={{ id: "tipo-ficticio", duracaoMin: 30 }}
          onEscolherTipo={vi.fn()}
          onMarcarEm={vi.fn()}
          onMarcarComProfissional={vi.fn()}
          {...props}
        />
      </QueryClientProvider>,
    );
  });
}

const TEXTO_FEEGOW = "Os horários desta clínica ficam no Feegow.";
const TEXTO_AMIGO = "A agenda desta clínica está no Amigo: as consultas daqui espelham as de lá.";
const TEXTO_ERRO = "Não consegui carregar os horários.";

function conferirFaixa(faixa: HTMLElement, texto: string) {
  expect(faixa).toHaveAttribute("data-motivo", "agenda-externa");
  expect(faixa).toHaveTextContent(texto);
  expect(screen.queryByText(TEXTO_ERRO)).not.toBeInTheDocument();
  expect(showApiError).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchFicticio);
  fetchFicticio.mockImplementation(async () => responderComVagas());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("grade com agenda externa", () => {
  it("orienta a gestão para o Feegow sem consultar horários locais", async () => {
    await montar({ agendaExterna: "feegow", podeAbrirFeegow: true });
    const faixa = screen.getByTestId("motivo-da-grade");
    conferirFaixa(faixa, TEXTO_FEEGOW);
    expect(within(faixa).getByRole("link", { name: "Abrir agenda Feegow" })).toHaveAttribute(
      "href",
      FEEGOW_AGENDA_PATH,
    );
    expect(fetchFicticio).not.toHaveBeenCalled();
  });

  it("orienta o atendente a procurar a equipe, sem oferecer o link de gestão", async () => {
    await montar({ agendaExterna: "feegow" });
    const faixa = screen.getByTestId("motivo-da-grade");
    conferirFaixa(faixa, TEXTO_FEEGOW);
    expect(faixa).toHaveTextContent("Consulte a equipe responsável pela agenda da clínica.");
    expect(within(faixa).queryByRole("link")).not.toBeInTheDocument();
    expect(fetchFicticio).not.toHaveBeenCalled();
  });

  it("orienta para o Amigo sem consultar horários locais", async () => {
    await montar({ agendaExterna: "amigo" });
    const faixa = screen.getByTestId("motivo-da-grade");
    conferirFaixa(faixa, TEXTO_AMIGO);
    expect(
      within(faixa).getByRole("link", { name: "Marcar uma consulta no Amigo" }),
    ).toHaveAttribute("href", "/app/integrations/amigo?aba=agenda");
    expect(fetchFicticio).not.toHaveBeenCalled();
  });

  it("não consulta horários por profissional no Quadro com Feegow ativo", async () => {
    await montar({ agendaExterna: "feegow", visao: "quadro" });
    conferirFaixa(screen.getByTestId("motivo-da-grade"), TEXTO_FEEGOW);
    expect(fetchFicticio).not.toHaveBeenCalled();
  });

  it.each([
    ["feegow", "dia", TEXTO_FEEGOW],
    ["amigo", "dia", TEXTO_AMIGO],
    ["feegow", "quadro", TEXTO_FEEGOW],
    ["amigo", "quadro", TEXTO_AMIGO],
  ] as const)("reconhece a troca para %s na visão %s sem toast", async (agenda, visao, texto) => {
    responderComErro(422, `agenda_${agenda}_context_required`);
    await montar({ agendaExterna: null, visao });
    conferirFaixa(await screen.findByTestId("motivo-da-grade"), texto);
    expect(fetchFicticio).toHaveBeenCalledTimes(1);
    if (visao === "quadro") {
      expect(fetchFicticio.mock.calls[0]?.[0]).toContain("owner_user_id=profissional-ficticio");
    }
  });

  it.each([
    [500, "internal_error"],
    [422, "validation_failed"],
  ])("mantém a faixa de falha e o toast para %s %s", async (status, code) => {
    responderComErro(status, code);
    await montar();
    expect(await screen.findByText(TEXTO_ERRO)).toBeInTheDocument();
    expect(showApiError).toHaveBeenCalledWith(expect.objectContaining({ status, code }));
  });

  it("mantém a faixa de falha e o toast quando a rede cai", async () => {
    fetchFicticio.mockRejectedValue(new TypeError("Rede indisponível"));
    await montar();
    expect(await screen.findByText(TEXTO_ERRO, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(showApiError).toHaveBeenCalledTimes(1);
  });

  it("continua mostrando a vaga publicada na agenda local, sem faixa", async () => {
    await montar();
    expect(await screen.findByRole("button", { name: /^Marcar às 10:00 de / })).toBeEnabled();
    expect(screen.queryByTestId("motivo-da-grade")).not.toBeInTheDocument();
    expect(showApiError).not.toHaveBeenCalled();
  });
});
