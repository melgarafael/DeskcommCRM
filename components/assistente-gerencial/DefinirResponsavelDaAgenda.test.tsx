import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DefinirResponsavelDaAgenda } from "./DefinirResponsavelDaAgenda";

const m = vi.hoisted(() => ({ post: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: m.post } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => ({ orgId: "empresa" }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/agenda/usePessoasDaAgenda", () => ({
  usePessoasDaAgenda: () => ({ data: [{ id: "pessoa", nome: "Ana" }], isSuccess: true }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("abre e cancela sem gravar e só confirma depois de salvar e reler", async () => {
  const u = userEvent.setup();
  render(<DefinirResponsavelDaAgenda orgId="empresa" tipoId="tipo" nome="Consulta" />);
  const abrir = screen.getByRole("button", { name: /Definir responsável.*Consulta/ });
  await u.click(abrir);
  await u.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(m.post).not.toHaveBeenCalled();
  await u.click(abrir);
  await u.selectOptions(screen.getByRole("combobox"), "pessoa");
  m.post.mockResolvedValueOnce({ data: { confirmado: true } });
  await u.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Responsável salvo e conferido.");
  expect(m.post).toHaveBeenCalledWith("/api/v1/assistente-gerencial/agenda/responsavel", {
    organizacao_da_proposta: "empresa",
    tipo_id: "tipo",
    responsavel_id: "pessoa",
  });
});
