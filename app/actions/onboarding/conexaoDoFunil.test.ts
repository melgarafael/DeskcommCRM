import { beforeEach, expect, it, vi } from "vitest";
import { prepararConexaoDoFunil } from "./conexaoDoFunil";

const m = vi.hoisted(() => ({
  ctx: vi.fn(),
  estado: vi.fn(),
  ativo: vi.fn(),
  loginAtivo: vi.fn(),
  login: vi.fn(),
  conexao: vi.fn(),
}));
vi.mock("./_shared", () => ({ requireOnboardingCtx: m.ctx, loadOnboardingState: m.estado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.loginAtivo }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: m.ativo }));
vi.mock("@/lib/assistente-gerencial/conexao-do-funil", () => ({ conexaoDoFunil: m.conexao }));
vi.mock("@/lib/ai/credenciais/sessao-de-login", () => ({ sessaoDeLogin: m.login }));

const org = "11111111-1111-4111-8111-111111111111";
const usuario = "22222222-2222-4222-8222-222222222222";
const pedido = { org, usuario, acao: "login" as const };
beforeEach(() => {
  vi.clearAllMocks();
  m.ctx.mockResolvedValue({ orgId: org, userId: usuario, role: "admin" });
  m.estado.mockResolvedValue({ onboardedAt: null });
  m.ativo.mockResolvedValue(true);
  m.loginAtivo.mockResolvedValue(true);
});
it.each(["empresa", "usuario", "papel", "modulo", "login", "concluido", "sessao"])(
  "barra login fora do contexto da aba (%s)",
  async (caso) => {
    if (caso === "empresa")
      m.ctx.mockResolvedValue({ orgId: usuario, userId: usuario, role: "admin" });
    if (caso === "usuario") m.ctx.mockResolvedValue({ orgId: org, userId: org, role: "admin" });
    if (caso === "papel") m.ctx.mockResolvedValue({ orgId: org, userId: usuario, role: "manager" });
    if (caso === "modulo") m.ativo.mockResolvedValue(false);
    if (caso === "login") m.loginAtivo.mockResolvedValue(false);
    if (caso === "concluido") m.estado.mockResolvedValue({ onboardedAt: "hoje" });
    if (caso === "sessao") m.ctx.mockRejectedValue(new Error("sem acesso"));
    expect(await prepararConexaoDoFunil(pedido)).toBeNull();
    expect(m.login).not.toHaveBeenCalled();
    expect(m.conexao).not.toHaveBeenCalled();
  },
);
it("inicia o login vinculado à sessão somente quando solicitado", async () => {
  m.login.mockResolvedValue({
    sessaoPkce: { url: "link", codeVerifier: "verificador", outro: "privado" },
  });
  expect(await prepararConexaoDoFunil(pedido)).toEqual({
    estado: "login",
    url: "link",
    codeVerifier: "verificador",
  });
  expect(m.login).toHaveBeenCalledWith(org, usuario);
  await prepararConexaoDoFunil({ ...pedido, acao: "conferir" });
  expect(m.conexao).toHaveBeenCalledWith(org, false);
  expect(m.login).toHaveBeenCalledTimes(1);
});
