import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Stage } from "@/lib/kanban/types";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u-1" }),
  useAuth: () => ({ user: { id: "u-1" }, activeOrg: { orgId: "org-1", role: "admin" } }),
  useActiveOrg: () => ({ orgId: "org-1", role: "admin" }),
  usePermission: () => true,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(),
}));

import { NewLeadDialog } from "./NewLeadDialog";

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response('{"data":[]}', {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
});

function montar(settings?: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dialogo = (open: boolean, stages: Stage[]) => (
    <QueryClientProvider client={client}>
      <NewLeadDialog
        open={open}
        onOpenChange={() => {}}
        pipelineId="11111111-1111-4111-8111-111111111111"
        stages={stages}
        leads={[]}
        settings={settings}
      />
    </QueryClientProvider>
  );
  const montagem = render(dialogo(true, []));
  return (open: boolean, stages: Stage[] = []) => montagem.rerender(dialogo(open, stages));
}

it("Etapa nomeia e foca o seletor vazio, inclusive após fechar e reabrir", async () => {
  const user = userEvent.setup();
  const atualizar = montar();

  for (let abertura = 0; abertura < 2; abertura++) {
    const seletor = screen.getByLabelText("Etapa", { exact: true });
    expect(seletor).toHaveRole("combobox");
    expect(seletor).toHaveAccessibleName("Etapa");
    expect(seletor).toHaveTextContent("Selecione a etapa");
    const recebeuFoco = vi.fn();
    seletor.addEventListener("focus", recebeuFoco);
    await user.click(screen.getByText("Etapa", { exact: true }));
    expect(recebeuFoco).toHaveBeenCalled();
    // O clique nativo do rótulo também abre o Select real do Radix.
    expect(seletor).toHaveAttribute("aria-expanded", "true");
    expect(seletor).toHaveAccessibleName("Etapa");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(seletor).toHaveFocus());
    expect(fetch).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: "POST" }),
    );
    atualizar(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    atualizar(true);
  }
});

function etapa(id: string, name: string, flags: Partial<Stage> = {}): Stage {
  return {
    id,
    organization_id: "org-1",
    pipeline_id: "p-1",
    name,
    slug: id,
    position: 0,
    color: null,
    is_won: false,
    is_lost: false,
    is_archived: false,
    expected_duration_hours: null,
    ...flags,
  };
}

it.each(
  Array.from({ length: 8 }, (_, combinacao) => ({
    is_won: Boolean(combinacao & 1),
    is_lost: Boolean(combinacao & 2),
    is_archived: Boolean(combinacao & 4),
  })),
)("mantém nome, teclado e seleção com as flags %j, após carregamento tardio", async (flags) => {
  const user = userEvent.setup();
  const atualizar = montar();
  const aberta = etapa("aberta", "Prospecção");
  const outra = etapa("outra", "Negociação internacional — São Luís / 東京 / Київ", flags);
  atualizar(true, [aberta, outra]);

  const seletor = screen.getByLabelText("Etapa", { exact: true });
  expect(seletor).toHaveAccessibleName("Etapa");
  expect(seletor).toHaveTextContent("Prospecção");
  seletor.focus();
  await user.keyboard("{Enter}");
  expect(seletor).toHaveAttribute("aria-expanded", "true");
  expect(seletor).toHaveAccessibleName("Etapa");

  if (flags.is_archived) {
    expect(screen.queryByRole("option", { name: outra.name })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
  } else {
    expect(screen.getByRole("option", { name: outra.name })).toBeVisible();
    await user.keyboard("{End}{Enter}");
  }

  await waitFor(() => expect(seletor).toHaveFocus());
  expect(seletor).toHaveAttribute("aria-expanded", "false");
  expect(seletor).toHaveTextContent(flags.is_archived ? aberta.name : outra.name);
  expect(seletor).toHaveAccessibleName("Etapa");
  atualizar(false);
  atualizar(true, [aberta, outra]);
  expect(screen.getByLabelText("Etapa", { exact: true })).toHaveTextContent(
    flags.is_archived ? aberta.name : outra.name,
  );
});

it("recalcula exigências, envia a etapa escolhida e restaura a etapa inicial após salvar", async () => {
  const user = userEvent.setup();
  const aberta = etapa("22222222-2222-4222-8222-222222222222", "Prospecção");
  const outra = etapa("33333333-3333-4333-8333-333333333333", "Qualificação");
  const atualizar = montar({
    fields: [
      {
        key: "detalhe",
        label: "Detalhe da etapa",
        type: "text",
        obrigatorio_em: { etapas: [outra.id] },
      },
    ],
  });
  atualizar(true, [aberta, outra]);
  expect(screen.queryByLabelText("Detalhe da etapa")).not.toBeInTheDocument();
  const seletor = screen.getByLabelText("Etapa", { exact: true });
  seletor.focus();
  await user.keyboard("{Enter}{ArrowDown}{Enter}");
  await user.type(await screen.findByLabelText("Detalhe da etapa"), "Cliente qualificado");
  await user.type(screen.getByLabelText("Título"), "Nova proposta");
  await user.click(screen.getByRole("button", { name: "Criar negócio", exact: true }));

  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/leads",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  const chamada = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(chamada?.[1]?.body))).toMatchObject({
    stage_id: outra.id,
    custom_fields: { detalhe: "Cliente qualificado" },
  });
  await waitFor(() => expect(seletor).toHaveTextContent(aberta.name));
  expect(seletor).toHaveAccessibleName("Etapa");
  expect(screen.queryByLabelText("Detalhe da etapa")).not.toBeInTheDocument();
});
