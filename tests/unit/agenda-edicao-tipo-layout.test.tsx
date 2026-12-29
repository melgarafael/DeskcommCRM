/**
 * O FORMULÁRIO DE EDIÇÃO NÃO MISTURA IDENTIDADE COM LEMBRETE.
 *
 * Nome, duração e quem atende vivem numa grade; cada aviso no WhatsApp é um
 * cartão próprio, com antecedência e mensagem, que se soma com um botão.
 * Esta suíte trava a separação e o "adicionar" — sem o segundo, a lista
 * dinâmica vira de novo os dois campos fixos de antes.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { apiClient } from "@/lib/api/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TiposDeAgendamentoClient,
  type TipoRow,
} from "@/app/app/settings/tenant/agenda/_client";

vi.mock("@/lib/api/client", () => ({ apiClient: { patch: vi.fn(async () => ({})) } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/components/agenda/AgendasConectadas", () => ({ AgendasConectadas: () => null }));
vi.mock("@/components/agenda/PrazosDePresenca", () => ({ PrazosDePresenca: () => null }));
vi.mock("@/components/agenda/ClientePelaAgenda", () => ({ ClientePelaAgenda: () => null }));
vi.mock("@/components/agenda/DiasBloqueados", () => ({ DiasBloqueados: () => null }));

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const TIPO: TipoRow = {
  id: ID,
  name: "Atendimento",
  slug: "atendimento",
  description: null,
  category: "consulta",
  duration_minutes: 60,
  slot_interval_minutes: 720,
  location_kind: "in_person",
  location_details: null,
  default_owner_user_id: "user-1",
  requires_confirmation: false,
  is_active: true,
  default_price_cents: null,
  reminder_enabled: true,
  reminder_minutes_before: 1440,
  reminder_extra_offsets_minutes: [180],
  reminder_body: "Amanhã tem",
  reminder_bodies: { "180": "Falta pouco" },
};

afterEach(() => {
  cleanup();
});

describe("edição do tipo — lembretes dinâmicos", () => {
  it("os cartões de aviso não compartilham a grade com o nome do tipo", async () => {
    render(
      <TiposDeAgendamentoClient
        tiposIniciais={[TIPO]}
        pessoas={[{ id: "user-1", papel: "admin", nome: "Secretária" }]}
        podeEditar
        usuarioAtualId="user-1"
        podeConfigurarGoogle={false}
        clientePelaAgendaLigado={false}
        colegasPodemMexerNaAgendaLigado={true}
        podeMudarAgendaDosColegas={false}
        podeLigarClientePelaAgenda={false}
        meetAbertoLigado={false}
        podeMudarMeetAberto={false}
      />,
    );

    await userEvent.click(screen.getByTestId(`editar-${ID}`));

    const nome = screen.getByTestId(`editar-nome-${ID}`);
    const minutos = screen.getByTestId(`editar-lembrete-minutos-${ID}`);
    const lista = minutos.closest("ul");

    expect(lista, "a lista de lembretes sumiu").toBeTruthy();
    expect(lista).toContainElement(minutos);
    expect(lista).not.toContainElement(nome);
  });

  it("cada aviso já gravado chega com o próprio texto, e dá para somar outro", async () => {
    render(
      <TiposDeAgendamentoClient
        tiposIniciais={[TIPO]}
        pessoas={[{ id: "user-1", papel: "admin", nome: "Secretária" }]}
        podeEditar
        usuarioAtualId="user-1"
        podeConfigurarGoogle={false}
        clientePelaAgendaLigado={false}
        colegasPodemMexerNaAgendaLigado={true}
        podeMudarAgendaDosColegas={false}
        podeLigarClientePelaAgenda={false}
        meetAbertoLigado={false}
        podeMudarMeetAberto={false}
      />,
    );

    await userEvent.click(screen.getByTestId(`editar-${ID}`));

    expect(screen.getByTestId(`editar-lembrete-texto-${ID}`)).toHaveValue("Amanhã tem");
    expect(screen.getByTestId(`editar-lembrete-texto-${ID}-1`)).toHaveValue("Falta pouco");

    await userEvent.click(screen.getByTestId(`editar-lembrete-adicionar-${ID}`));
    expect(screen.getByTestId(`editar-lembrete-texto-${ID}-2`)).toBeInTheDocument();
    expect(screen.getByTestId(`editar-lembrete-texto-${ID}-2`)).toHaveValue("");
  });
});

function editorDeIntervalo(tipo: TipoRow) {
  return (
    <TiposDeAgendamentoClient
      tiposIniciais={[tipo]}
      pessoas={[{ id: "user-1", papel: "admin", nome: "Secretária" }]}
      podeEditar
      usuarioAtualId="user-1"
      podeConfigurarGoogle={false}
      clientePelaAgendaLigado={false}
      colegasPodemMexerNaAgendaLigado={true}
      podeMudarAgendaDosColegas={false}
      podeLigarClientePelaAgenda={false}
      meetAbertoLigado={false}
      podeMudarMeetAberto={false}
    />
  );
}

it.each([30, null])("shows the saved slot interval and submits %s", async (intervalo) => {
  vi.mocked(apiClient.patch).mockClear();
  const user = userEvent.setup();
  render(editorDeIntervalo(TIPO));

  await user.click(screen.getByTestId(`editar-${ID}`));
  const campo = screen.getByTestId(`editar-intervalo-${ID}`);
  expect(campo).toHaveValue(720);
  await user.clear(campo);
  if (intervalo !== null) await user.type(campo, String(intervalo));
  await user.click(screen.getByTestId(`salvar-${ID}`));

  expect(apiClient.patch).toHaveBeenCalledWith("/api/v1/agenda/tipos", expect.objectContaining({
    id: ID,
    slot_interval_minutes: intervalo,
  }));
});

it.each([720, null])("omits an untouched interval of %s when saving another setting", async (saved) => {
  vi.mocked(apiClient.patch).mockClear();
  const user = userEvent.setup();
  const tipo = { ...TIPO, slot_interval_minutes: saved };
  render(editorDeIntervalo(tipo));

  await user.click(screen.getByTestId(`editar-${ID}`));
  expect(screen.getByTestId(`editar-intervalo-${ID}`)).toHaveValue(saved);
  const name = screen.getByTestId(`editar-nome-${ID}`);
  await user.clear(name);
  await user.type(name, "Revised name");
  await user.click(screen.getByTestId(`salvar-${ID}`));

  const payload = vi.mocked(apiClient.patch).mock.calls[0]?.[1];
  expect(payload).toMatchObject({ id: ID, name: "Revised name" });
  expect(payload).not.toHaveProperty("slot_interval_minutes");
});

it("keeps the opened interval as the comparison point after a server refresh", async () => {
  vi.mocked(apiClient.patch).mockClear();
  const user = userEvent.setup();
  const view = render(editorDeIntervalo(TIPO));

  await user.click(screen.getByTestId(`editar-${ID}`));
  const campo = screen.getByTestId(`editar-intervalo-${ID}`);
  await user.clear(campo);
  await user.type(campo, "720");
  view.rerender(editorDeIntervalo({ ...TIPO, slot_interval_minutes: 30 }));
  expect(campo).toHaveValue(720);
  await user.click(screen.getByTestId(`salvar-${ID}`));

  const payload = vi.mocked(apiClient.patch).mock.calls[0]?.[1];
  expect(payload).toMatchObject({ id: ID });
  expect(payload).not.toHaveProperty("slot_interval_minutes");
});
