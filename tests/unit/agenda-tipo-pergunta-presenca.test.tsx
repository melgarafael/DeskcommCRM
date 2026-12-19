/**
 * O INTERRUPTOR DA PERGUNTA DE PRESENÇA EXISTE NA TELA (#5147).
 *
 * Antes, `reminder_confirm_presence` só ligava por `POST/PATCH
 * /api/v1/agenda/tipos`: um campo de schema sem controle na tela faria o
 * operador concluir que não há como ativar. Esta suíte prende os dois sentidos:
 * o estado que chega do banco, o envio do valor no "Salvar" e o texto em
 * espanhol no dicionário (o guarda de i18n cobra a chave; aqui garantimos que a
 * opção nova não nasceu só em português).
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TiposDeAgendamentoClient, type TipoRow } from "@/app/app/settings/tenant/agenda/_client";
import { apiClient } from "@/lib/api/client";
import { DICIONARIO } from "@/lib/i18n/dicionario";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/components/agenda/AgendasConectadas", () => ({ AgendasConectadas: () => null }));
vi.mock("@/components/agenda/PrazosDePresenca", () => ({ PrazosDePresenca: () => null }));
vi.mock("@/components/agenda/ClientePelaAgenda", () => ({ ClientePelaAgenda: () => null }));
vi.mock("@/components/agenda/DiasBloqueados", () => ({ DiasBloqueados: () => null }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    patch: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
    get: vi.fn(async () => ({})),
  },
}));

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const ROTULO = "Perguntar ao cliente se vai comparecer";
const AJUDA =
  'O lembrete leva os botões "Confirmo" e "Não vou poder ir". No "Confirmo", a conversa e a demanda abertas pelo toque voltam a encerrar, sem acordar a IA; no "Não vou poder ir", a demanda fica aberta com a equipe e o atendimento segue.';

const TIPO: TipoRow = {
  id: ID,
  name: "Consulta",
  slug: "consulta",
  description: null,
  category: "consulta",
  duration_minutes: 30,
  location_kind: "in_person",
  location_details: null,
  default_owner_user_id: "user-1",
  requires_confirmation: false,
  is_active: true,
  default_price_cents: null,
  reminder_enabled: true,
  reminder_confirm_presence: true,
  reminder_minutes_before: 1440,
  reminder_extra_offsets_minutes: [180],
  reminder_body: "Amanhã tem",
  reminder_bodies: { "180": "Falta pouco" },
};

function renderizar(tipo: TipoRow) {
  return render(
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
    />,
  );
}

beforeEach(() => {
  vi.mocked(apiClient.patch).mockClear();
});

afterEach(() => {
  cleanup();
});

describe("o interruptor de pergunta de presença no tipo (#5147)", () => {
  it("aparece no formulário do tipo, chega marcado conforme o banco e desmarcar vai no PATCH", async () => {
    renderizar(TIPO);
    await userEvent.click(screen.getByTestId(`editar-${ID}`));

    const interruptor = screen.getByTestId(`editar-lembrete-confirmar-presenca-${ID}`);
    expect(interruptor).toBeChecked();
    expect(screen.getByText(ROTULO)).toBeInTheDocument();
    expect(screen.getByText(AJUDA)).toBeInTheDocument();

    await userEvent.click(interruptor);
    await userEvent.click(screen.getByTestId(`salvar-${ID}`));

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    expect(apiClient.patch).toHaveBeenCalledWith(
      "/api/v1/agenda/tipos",
      expect.objectContaining({ id: ID, reminder_confirm_presence: false }),
    );
  });

  it("com o lembrete desligado o interruptor fica desabilitado e o PATCH não liga um aviso que não sai", async () => {
    renderizar({ ...TIPO, reminder_enabled: false, reminder_confirm_presence: true });
    await userEvent.click(screen.getByTestId(`editar-${ID}`));

    const interruptor = screen.getByTestId(`editar-lembrete-confirmar-presenca-${ID}`);
    expect(interruptor).toBeDisabled();
    await userEvent.click(screen.getByTestId(`salvar-${ID}`));
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    expect(apiClient.patch).toHaveBeenCalledWith(
      "/api/v1/agenda/tipos",
      expect.objectContaining({ id: ID, reminder_enabled: false, reminder_confirm_presence: false }),
    );
  });

  it("as duas frases novas têm espanhol no dicionário", () => {
    expect(DICIONARIO[ROTULO]?.es).toBe("Preguntar al cliente si va a asistir");
    expect(DICIONARIO[AJUDA]?.es).toContain('"Confirmo" y "No voy a poder ir"');
  });
});
