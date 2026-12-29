/**
 * O NOVO NEGÓCIO NO CELULAR.
 *
 * Medido no Chromium a 360px, antes do conserto: o conteúdo do campo de data
 * tinha 159px num campo de 147px (o ícone saía cortado), "Valor recorrente
 * (mensal)" quebrava em duas linhas e desalinhava do vizinho, e os botões do
 * rodapé tinham 0px entre si. Imagens em `evidence/novo-negocio-no-celular/`.
 *
 * jsdom não faz layout; aqui se prende o que decide o layout, que são as classes.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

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
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"data":[]}', { headers: { "content-type": "application/json" } })),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NewLeadDialog open onOpenChange={() => {}} pipelineId="p-1" stages={[]} leads={[]} />
    </QueryClientProvider>,
  );
});

it.each(["Fechamento previsto", "Duração (meses)"])(
  "%s ocupa a linha inteira no celular e divide a linha a partir de `sm`",
  (rotulo) => {
    const par = screen.getByLabelText(rotulo).closest(".grid");
    expect(par).toHaveClass("grid-cols-1", "sm:grid-cols-2");
  },
);

it("os botões do rodapé têm espaço entre si também em coluna", () => {
  expect(screen.getByRole("button", { name: "Criar negócio" }).parentElement).toHaveClass(
    "flex-col-reverse",
    "max-sm:gap-2",
  );
});

it("Nova conversa usa a mesma variante de botão do Novo negócio, a primária", () => {
  const fonte = readFileSync("components/inbox/PainelIniciarConversa.tsx", "utf8");
  // Do início da tag até o fim dela, em volta da âncora do botão.
  const ancora = fonte.indexOf('data-testid="nova-conversa-no-celular"');
  expect(ancora).toBeGreaterThan(-1);
  const atributos = fonte.slice(fonte.lastIndexOf("<", ancora), fonte.indexOf("onClick", ancora));
  expect(atributos).toMatch(/^<Button\b/);
  expect(atributos).not.toContain("variant=");
});
