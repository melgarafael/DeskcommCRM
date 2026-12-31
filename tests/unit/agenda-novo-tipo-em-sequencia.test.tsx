import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { TiposDeAgendamentoClient } from "@/app/app/settings/tenant/agenda/_client";
import { apiClient } from "@/lib/api/client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(async () => ({})) } }));
vi.mock("@/components/agenda/PrazosDePresenca", () => ({ PrazosDePresenca: () => null }));
vi.mock("@/components/agenda/DiasBloqueados", () => ({ DiasBloqueados: () => null }));

it.each([false, true])("starts fresh after saving a type (service draft: %s)", async (draft) => {
  const user = userEvent.setup();
  vi.mocked(apiClient.post).mockClear();
  render(
    <TiposDeAgendamentoClient
      tiposIniciais={[]}
      pessoas={[{ id: "creator", papel: "admin", nome: "Alex" }]}
      usuarioAtualId="creator"
      podeEditar
      podeConfigurarGoogle={false}
      clientePelaAgendaLigado={false}
      podeLigarClientePelaAgenda={false}
      colegasPodemMexerNaAgendaLigado={false}
      podeMudarAgendaDosColegas={false}
      meetAbertoLigado={false}
      podeMudarMeetAberto={false}
    />,
  );

  await user.click(screen.getByTestId("abrir-novo-tipo"));
  await user.type(screen.getByTestId("novo-tipo-nome"), "First");
  await user.type(screen.getByTestId("novo-tipo-intervalo"), "30");
  if (draft) {
    await user.click(screen.getByRole("checkbox", { name: "Criar como serviço em rascunho" }));
  } else {
    await user.selectOptions(screen.getByTestId("novo-tipo-dono"), "");
  }
  await user.click(screen.getByTestId("salvar-novo-tipo"));
  const first = vi.mocked(apiClient.post).mock.calls[0]![1];
  expect(first).toHaveProperty("slot_interval_minutes", 30);
  if (draft) expect(first).toMatchObject({ service_draft: true });
  else expect(first).not.toHaveProperty("default_owner_user_id");

  await user.click(await screen.findByTestId("abrir-novo-tipo"));
  expect(screen.getByTestId("novo-tipo-intervalo")).toHaveValue(null);
  await user.type(screen.getByTestId("novo-tipo-nome"), "Second");
  await user.click(screen.getByTestId("salvar-novo-tipo"));
  const second = vi.mocked(apiClient.post).mock.calls[1]![1];
  expect(second).not.toHaveProperty("service_draft");
  expect(second).not.toHaveProperty("slot_interval_minutes");
  expect(second).toMatchObject({ name: "Second", default_owner_user_id: "creator" });
});
