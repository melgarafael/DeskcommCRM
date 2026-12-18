import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";

import { salvarLinkRastreavel } from "@/app/actions/settings/linksRastreaveis";
import type { LinkRastreavel } from "@/lib/plataformas-de-anuncio/rastreio/contrato";
import { LinksRastreaveis } from "./_linksRastreaveis";

vi.mock("@/app/actions/settings/linksRastreaveis", () => ({ salvarLinkRastreavel: vi.fn() }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const first: LinkRastreavel = {
  id: "11223344-1111-4111-8111-112233445566",
  organization_id: "org",
  name: "First campaign",
  whatsapp_e164: "+5511999999999",
  message_template: "More details",
  use_case: "site",
  utm: {},
  enabled: true,
};
const second = { ...first, id: "11223344-1111-4111-8111-112233445567", name: "Second campaign" };

function edit(link: LinkRastreavel) {
  const row = screen.getByRole("row", { name: new RegExp(link.name) });
  fireEvent.click(within(row).getByRole("button", { name: "Editar" }));
}

function changeName(value: string) {
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value } });
}

function startSave() {
  let finish!: () => void;
  const pending = new Promise<{ ok: true; id: string }>((resolve) => {
    finish = () => resolve({ ok: true, id: first.id });
  });
  vi.mocked(salvarLinkRastreavel).mockReturnValueOnce(pending);
  fireEvent.click(screen.getByRole("button", { name: "Salvar link" }));
  expect(salvarLinkRastreavel).toHaveBeenCalledOnce();
  return async () => {
    await act(async () => {
      finish();
      await pending;
    });
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("keeps another link's draft when an earlier save resolves", async () => {
  render(<LinksRastreaveis links={[first, second]} metricas={[]} idioma="pt-BR" />);
  edit(first);
  const finish = startSave();
  edit(second);
  changeName("Second campaign, revised");
  await finish();
  expect(screen.getByLabelText("Nome")).toHaveValue("Second campaign, revised");
  expect(
    screen.getByText(window.location.origin + "/api/v1/rastreio/" + second.id),
  ).toBeInTheDocument();
});

it("keeps edits made while creating a link and uses the returned ID on the next save", async () => {
  render(<LinksRastreaveis links={[]} metricas={[]} idioma="pt-BR" />);
  changeName("First campaign");
  fireEvent.change(screen.getByLabelText("WhatsApp com código do país"), {
    target: { value: first.whatsapp_e164 },
  });
  const finish = startSave();
  changeName("First campaign, revised");
  await finish();
  expect(screen.getByLabelText("Nome")).toHaveValue("First campaign, revised");
  vi.mocked(salvarLinkRastreavel).mockResolvedValueOnce({ ok: true, id: first.id });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Salvar link" }));
  });
  expect(salvarLinkRastreavel).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: first.id, name: "First campaign, revised" }),
  );
});

it("does not attach the previous creation's ID to a new draft", async () => {
  render(<LinksRastreaveis links={[]} metricas={[]} idioma="pt-BR" />);
  changeName("First campaign");
  fireEvent.change(screen.getByLabelText("WhatsApp com código do país"), {
    target: { value: first.whatsapp_e164 },
  });
  const finish = startSave();
  fireEvent.click(screen.getByRole("button", { name: "Novo link" }));
  changeName("Second campaign");
  await finish();
  expect(screen.getByLabelText("Nome")).toHaveValue("Second campaign");
  expect(screen.getByRole("heading", { name: "Novo link" })).toBeInTheDocument();
});

describe("links rastreáveis", () => {
  it("ordena antes de paginar e mantém as métricas junto ao link", async () => {
    const links = Array.from({ length: 25 }, (_, i) => ({
      id: `id-${i}`,
      organization_id: "org",
      name: `Link ${String(24 - i).padStart(2, "0")}`,
      whatsapp_e164: "+5511999999999",
      message_template: "Olá",
      use_case: "site" as const,
      utm: {},
      enabled: true,
    }));
    const metricas = links.map((l, i) => ({ link_id: l.id, clicks: i, contacts: 0, leads: 0 }));
    const user = userEvent.setup();
    render(<LinksRastreaveis links={links} metricas={metricas} idioma="pt-BR" />);
    expect(screen.getByText("Link 24")).toBeInTheDocument();
    expect(screen.queryByText("Link 00")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Nome/ }));
    const linha = screen.getByText("Link 00").closest("tr");
    expect(linha).not.toBeNull();
    expect(within(linha!).getByText("24")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Link 24")).toBeInTheDocument();
  });
});
