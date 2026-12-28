/**
 * Testes de tela do botão Agendar e da exibição da data agendada (#6145, saída 3).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DetalheDaCampanha } from "./_client";

const estado = vi.hoisted(() => ({
  status: "ready" as string,
  scheduled_at: null as string | null,
  channel_session_id: "sessao-1" as string | null,
  janela_inicio_hora: null as number | null,
  janela_fim_hora: null as number | null,
  mutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({
    data: {
      id: "c1",
      name: "Campanha de Teste",
      status: estado.status,
      channel_session_id: estado.channel_session_id,
      channel_session_ids: [],
      snapshot_total: 10,
      snapshot_eligible: 10,
      snapshot_excluded: 0,
      scheduled_at: estado.scheduled_at,
      started_at: null,
      completed_at: null,
      cancelled_at: null,
      created_at: "2026-12-20T10:00:00.000Z",
      created_by: null,
      message_mode: "text",
      description: null,
      message_body: "Olá {{nome}}",
      email_subject: null,
      base_legal: "consent",
      lia_ref: null,
      audience_filter: {},
      content_version: 1,
      prepared_at: null,
      paused_at: null,
      failure_code: null,
      failure_detail: null,
      intervalo_segundos: null,
      janela_inicio_hora: estado.janela_inicio_hora,
      janela_fim_hora: estado.janela_fim_hora,
      teto_diario: null,
      teto_horario: null,
      modo_de_teste: null,
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMetricasDaCampanha: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
  useDestinatarios: () => ({ data: { pages: [] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: estado.mutate, isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [{ id: "sessao-1", display_name: "WhatsApp Principal" }],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 28, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  estado.status = "ready";
  estado.scheduled_at = null;
  estado.channel_session_id = "sessao-1";
  estado.janela_inicio_hora = null;
  estado.janela_fim_hora = null;
  estado.mutate.mockClear();
});

describe("Botão Agendar na tela de detalhes da campanha", () => {
  it.each(["ready", "paused"])("aparece quando o status é %s", (status) => {
    estado.status = status;
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByRole("button", { name: "Agendar" })).toBeTruthy();
  });

  it.each(["draft", "running", "scheduled", "completed", "cancelled"])(
    "não aparece quando o status é %s",
    (status) => {
      estado.status = status;
      render(<DetalheDaCampanha id="c1" />);
      expect(screen.queryByRole("button", { name: "Agendar" })).toBeNull();
    },
  );

  it("fica desabilitado quando a janela diária está incompleta ou pendente de salvar", () => {
    estado.status = "ready";
    estado.janela_inicio_hora = 9;
    estado.janela_fim_hora = null;
    render(<DetalheDaCampanha id="c1" />);

    const botao = screen.getByRole("button", { name: "Agendar" }) as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
  });

  it("abre o seletor inline, cita as duas janelas e bloqueia data vazia ou no passado", () => {
    estado.status = "ready";
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));

    const campo = screen.getByLabelText("Data e hora de início") as HTMLInputElement;
    expect(campo.type).toBe("datetime-local");
    expect(
      screen.getByText(
        "O horário escolhido usa o fuso do seu navegador. As janelas diárias de envio — a desta campanha (se configurada) e a do número (padrão 7h às 22h, em Conexões › Proteção de envio) — seguem o fuso da conexão e continuam valendo.",
      ),
    ).toBeTruthy();

    const confirmar = screen.getByRole("button", { name: "Confirmar agendamento" }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(true);

    fireEvent.change(campo, { target: { value: "2026-12-28T11:30" } });
    expect(confirmar.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("Escolha uma data e hora no futuro.");
  });

  it("envia scheduled_at em ISO-8601 UTC ao confirmar uma data futura", () => {
    estado.status = "ready";
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));

    const valorLocal = "2026-12-30T09:30";
    const campo = screen.getByLabelText("Data e hora de início");
    fireEvent.change(campo, { target: { value: valorLocal } });

    const confirmar = screen.getByRole("button", { name: "Confirmar agendamento" }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(false);
    fireEvent.click(confirmar);

    expect(estado.mutate).toHaveBeenCalledTimes(1);
    expect(estado.mutate).toHaveBeenCalledWith(
      {
        acao: "agendar",
        corpo: { scheduled_at: new Date(valorLocal).toISOString() },
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("mostra aviso específico de campanha sem número (e-mail)", () => {
    estado.status = "ready";
    estado.channel_session_id = null;
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));

    expect(
      screen.getByText(
        "O horário escolhido usa o fuso do seu navegador. A janela diária de envio desta campanha (se configurada) continua valendo.",
      ),
    ).toBeTruthy();
  });

  it("exibe a data agendada e como alterá-la quando o status é scheduled", () => {
    const iso = "2026-12-30T14:00:00.000Z";
    estado.status = "scheduled";
    estado.scheduled_at = iso;
    render(<DetalheDaCampanha id="c1" />);

    const texto = screen.getByTestId("data-agendada").textContent ?? "";
    const dataFormatada = new Date(iso).toLocaleString("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    });
    expect(texto).toContain("Agendada para");
    expect(texto).toContain(dataFormatada);
    expect(texto).toContain(
      "Para mudar a data, use Pausar e depois Agendar (Retomar inicia o envio na hora).",
    );
  });

  it("fecha o seletor de agendamento ao clicar em Retomar em campanha pausada", () => {
    estado.status = "paused";
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(screen.getByLabelText("Data e hora de início")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retomar" }));
    expect(screen.queryByLabelText("Data e hora de início")).toBeNull();
    expect(estado.mutate).toHaveBeenCalledTimes(1);
    expect(estado.mutate).toHaveBeenCalledWith({ acao: "retomar" });
  });
});
