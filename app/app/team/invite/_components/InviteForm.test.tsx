import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InviteForm } from "@/app/app/team/invite/_components/InviteForm";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const mocks = vi.hoisted(() => ({ mutateAsync: vi.fn() }));

vi.mock("@/hooks/team/useInviteMembers", () => ({
  useInviteMembers: () => ({
    mutateAsync: mocks.mutateAsync,
    isPending: false,
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const FRASE_PT =
  "O envio de e-mail ainda não está configurado. Copie o link abaixo e envie por outro canal. Quem administra a instalação configura o envio em Admin › E-mail.";
const FRASE_ES =
  "El envío de correo aún no está configurado. Copia el enlace de abajo y envíalo por otro canal. Quien administra la instalación configura el envío en Admin › Correo.";

beforeEach(() => {
  mocks.mutateAsync.mockReset();
  mocks.mutateAsync.mockResolvedValue({
    data: {
      sent: [
        {
          email: "pessoa@example.test",
          accept_url: "https://crm.example.test/team/accept-invite/token",
          email_dispatched: false,
          expires_at: "2026-12-31T12:00:00.000Z",
        },
      ],
      failed: [],
    },
  });
});

afterEach(() => {
  cleanup();
});

function enviarConvite(locale: "pt-BR" | "es") {
  render(
    <IdiomaProvider locale={locale}>
      <InviteForm />
    </IdiomaProvider>,
  );
  fireEvent.change(screen.getByLabelText(locale === "es" ? "Correos" : "E-mails"), {
    target: { value: "pessoa@example.test" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: locale === "es" ? "Enviar invitaciones" : "Enviar convites",
    }),
  );
}

describe("convite sem e-mail configurado fala com quem acabou de instalar (#6524)", () => {
  it("em português: explica o envio pendente, o link copiável e onde configurar — sem (DEV) e sem fornecedor", async () => {
    enviarConvite("pt-BR");

    await waitFor(() => {
      expect(screen.getByText(FRASE_PT)).toBeInTheDocument();
    });
    expect(screen.getByText("https://crm.example.test/team/accept-invite/token")).toBeInTheDocument();
    expect(screen.queryByText(/\(DEV\)/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Resend/i)).not.toBeInTheDocument();
  });

  it("em espanhol: usa a tradução equivalente do dicionário", async () => {
    enviarConvite("es");

    await waitFor(() => {
      expect(screen.getByText(FRASE_ES)).toBeInTheDocument();
    });
    expect(screen.queryByText(/\(DEV\)/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Resend/i)).not.toBeInTheDocument();
  });
});
