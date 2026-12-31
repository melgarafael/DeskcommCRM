import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));

import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { AcessosDaEquipe } from "./_acessosDaEquipe";

const membro = (id: string, nome: string, revogado = false) => ({
  user_id: id,
  full_name: nome,
  email: `${id}@a.test`,
  role: "agent",
  revoked_at: revogado ? "2026-01-01T00:00:00Z" : null,
});
const acesso = (id: string, action: string) => ({
  id,
  action,
  created_at: "2026-12-31T12:00:00Z",
  ip: "203.0.113.9",
  browser: "Chrome · Windows",
  user_agent: "ua",
});

beforeEach(() => {
  vi.mocked(apiClient.get).mockImplementation((async (url: string) => {
    if (url === "/api/v1/team") return { data: [membro("adm", "Admin"), membro("ana", "Ana"), membro("dono", "Dono"), membro("ex", "Saiu", true)] };
    if (url === "/api/v1/team/ana/logins") return { data: [acesso("1", "auth.login_failed")] };
    if (url === "/api/v1/team/dono/logins") throw new ApiError(403, "forbidden", undefined, "req", "Só o administrador da instalação vê.");
    return { data: [] };
  }) as never);
});

describe("AcessosDaEquipe", () => {
  it("abre em quem está olhando e troca de pessoa", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AcessosDaEquipe usuarioAtual="adm" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Nenhum acesso registrado neste período.")).toBeInTheDocument();
    await screen.findByRole("option", { name: "Ana" });
    expect(screen.queryByRole("option", { name: "Saiu" })).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Pessoa"), "ana");
    expect(await screen.findByText("Senha errada")).toBeInTheDocument();
    expect(screen.getByText("IP 203.0.113.9")).toBeInTheDocument();
    expect(screen.getByText("Chrome · Windows")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Pessoa"), "dono");
    expect(await screen.findByText("Só o administrador da instalação vê.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("IP 203.0.113.9")).not.toBeInTheDocument();
  });
});
