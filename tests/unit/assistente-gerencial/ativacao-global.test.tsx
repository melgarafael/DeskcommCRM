import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import FunilPage from "@/app/onboarding/funil/page";
import { ModulosManager } from "@/components/modulos/ModulosManager";
import { conexaoDoFunil } from "@/lib/assistente-gerencial/conexao-do-funil";
import { createAdminClient } from "@/lib/supabase/admin";
import { bancoDeDuasEmpresas } from "@/tests/helpers/postgrest-de-duas-empresas";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({
  escritaDeAdminOuRecusa: async () => ({ ok: true, ctx: { user: { id: "plataforma" } } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ readSupportContext: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "pessoa", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ role: "admin", orgId: "nova", name: "Exemplo" }),
}));
vi.mock("@/lib/onboarding/quadro-do-passo", () => ({
  dadosDoPasso: async () => {
    const { PACOTE_PADRAO } = await import("@/lib/onboarding/pacotes-de-funil");
    return { atual: null, sugestao: { origem: "ia", proposta: PACOTE_PADRAO.proposta } };
  },
}));
vi.mock("@/app/actions/onboarding/montarQuadro", () => ({
  aplicarQuadro: vi.fn(),
  pularQuadro: vi.fn(),
}));
vi.mock("@/app/actions/onboarding/conexaoDoFunil", () => ({ prepararConexaoDoFunil: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/conexao-do-funil", () => ({
  conexaoDoFunil: vi.fn(async () => ({
    estado: "configurar",
    assinatura: false,
    pendente: false,
    recusada: false,
    semModelo: false,
    opcoes: [],
  })),
}));

afterEach(cleanup);

it("do painel da instalação ao funil da próxima empresa, sem compartilhar provedor", async () => {
  const banco = bancoDeDuasEmpresas({
    modulos_instalados: [{ modulo: "studio", estado: "ativo" }],
  });
  vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
  const painel = render(
    <ModulosManager
      politica="individual"
      inicial={{
        disponiveis: [{ slug: "studio", nome: "Assistente do CRM", descricao: "" }],
        instalados: [
          {
            modulo: "studio",
            estado: "ativo",
            instalado_em: "",
            reaplicado_em: null,
            motivo_suspensao: null,
          },
        ],
      }}
    />,
  );
  const salvar = screen.getByRole("button", { name: "Salvar ativação" });
  expect(salvar).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Ligado por padrão para todas as empresas" }));
  expect(screen.getByText(/Quem desligou continua/)).toBeVisible();
  expect(banco.escritas()).toHaveLength(0);
  fireEvent.click(salvar);
  expect(await screen.findByRole("status")).toHaveTextContent("Ativação salva.");
  painel.unmount();

  banco.semear("organizations", [{ id: "nova", settings: {} }]);
  render(await FunilPage());
  expect(conexaoDoFunil).toHaveBeenCalledWith("nova");
  expect(screen.queryByRole("button", { name: "Enviar mensagem" })).toBeNull();
  fireEvent.click(screen.getByText("Continuar manualmente"));
  expect(screen.getByRole("button", { name: "Usar este quadro" })).toBeEnabled();
  expect(banco.escritas().map((e) => e.tabela)).toEqual(["platform_config"]);
});
