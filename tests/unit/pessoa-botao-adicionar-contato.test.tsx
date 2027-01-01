/**
 * A34 — A FICHA DA PESSOA TEM O BOTÃO "ADICIONAR CONTATO" À VISTA.
 *
 * Criar o contato já ligado à pessoa só existia como atalho dentro do diálogo
 * "Vincular contato". Agora há um botão próprio ao lado dele, para quem tem o
 * piso de atendente, e o clique abre o diálogo "Novo contato" (telefone e
 * e-mail) já ligado à pessoa. Sem esse piso (visualizador), nenhum dos dois
 * botões aparece.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const auth = vi.hoisted(() => ({ role: "agent" }));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false, support: false },
    activeOrg: { orgId: "o-1", role: auth.role },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { PersonDetailClient } from "@/app/app/people/[id]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function montar(locale: "pt-BR" | "es" = "pt-BR") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IdiomaProvider locale={locale}>
        <PersonDetailClient id="p-1" />
      </IdiomaProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.role = "agent";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        data: { person: { id: "p-1", full_name: "Ana Teste", email: null }, companies: [], contacts: [] },
      }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Ficha da pessoa › Adicionar contato", () => {
  it("o atendente vê o botão e o clique abre o diálogo Novo contato", async () => {
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Adicionar contato" }));
    expect(await screen.findByText("Novo contato")).toBeInTheDocument();
  });

  it("o atendente continua vendo também o Vincular contato", async () => {
    montar();
    expect(await screen.findByRole("button", { name: "Vincular contato" })).toBeInTheDocument();
  });

  it("o visualizador não vê nenhum dos dois botões", async () => {
    auth.role = "viewer";
    montar();
    await screen.findByText("Nenhum contato vinculado.");
    expect(screen.queryByRole("button", { name: "Adicionar contato" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vincular contato" })).toBeNull();
  });

  it("em espanhol o botão aparece traduzido", async () => {
    montar("es");
    expect(await screen.findByRole("button", { name: "Añadir contacto" })).toBeInTheDocument();
  });
});
