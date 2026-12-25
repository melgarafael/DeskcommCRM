/**
 * #5397 — a exclusão de um card AVULSO montava a pergunta por pedaços
 * (`${t("Excluir")} "${lead.title}"?`), e em espanhol a tela saía
 * `Eliminar "…"?`, sem o "¿" de abertura. A frase inteira passou a morar no
 * dicionário como `Excluir "{titulo}"?`, com o título por parâmetro — mesma
 * forma que o #5385 usou na confirmação do lote.
 *
 * O caso de espanhol é o que discrimina: com a concatenação de volta, ele
 * falha pelo texto exato (falta o "¿"), e o português segue verde.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Lead } from "@/lib/types/leads";

const idioma = vi.hoisted(() => ({ atual: "pt-BR" as "pt-BR" | "es" }));
const get = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ apiClient: { get, post: vi.fn(), patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
// O idioma da tela troca por caso: a MESMA montagem tem de sair em pt-BR e em es.
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir: traduzirDeVerdade } = await import("@/lib/i18n/dicionario");
  return { useT: () => (chave: string) => traduzirDeVerdade(chave, idioma.atual) };
});
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  usePermission: () => true,
}));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useWinLead: () => ({ mutate: vi.fn(), isPending: false }),
  useEditLead: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({
  useAssignableAgents: () => ({ data: [] }),
}));
vi.mock("@/components/kanban/LoseLeadDialog", () => ({ LoseLeadDialog: () => null }));
vi.mock("@/components/kanban/MoveToOtherPipelineDialog", () => ({
  MoveToOtherPipelineDialog: () => null,
}));
vi.mock("@/components/kanban/EditLeadDialog", () => ({ EditLeadDialog: () => null }));

const LEAD = {
  id: "l-1",
  title: "Proposta da ACME",
  owner_user_id: null,
  owner_agent_id: null,
} as unknown as Lead;

function renderMenu(lead: Lead = LEAD) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KanbanCardActions lead={lead} pipelineId="p-1" />
    </QueryClientProvider>,
  );
}

async function abrirConfirmacao(lead: Lead = LEAD) {
  const user = userEvent.setup();
  // Em espanhol o próprio rótulo do menu é traduzido; buscar sempre em pt-BR
  // mediria outra tela e o caso do "¿" nem chegaria a abrir.
  const rotuloDoMenu = idioma.atual === "es" ? "Acciones del negocio" : "Ações do negócio";
  const itemExcluir = idioma.atual === "es" ? "Eliminar" : "Excluir";
  renderMenu(lead);
  await user.click(screen.getByRole("button", { name: rotuloDoMenu }));
  await user.click(await screen.findByRole("menuitem", { name: itemExcluir }));
}

beforeEach(() => {
  idioma.atual = "pt-BR";
  get.mockReset();
  get.mockResolvedValue({ data: [] });
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe("confirmação de excluir o card avulso — a pergunta inteira no dicionário", () => {
  it('pt-BR continua exatamente como era: Excluir "titulo"?', async () => {
    await abrirConfirmacao();

    const titulo = await screen.findByText('Excluir "Proposta da ACME"?');
    expect(titulo).toBeTruthy();
    // O português não abre interrogação: nada de "¿" vazando pela chave.
    expect(titulo.textContent?.includes("¿")).toBe(false);
  });

  it('espanhol abre com o ¿: ¿Eliminar "titulo"?', async () => {
    idioma.atual = "es";
    await abrirConfirmacao();

    const titulo = await screen.findByText('¿Eliminar "Proposta da ACME"?');
    expect(titulo).toBeTruthy();
  });

  it("o título entra literal: `$$` do usuário não vira padrão de String.replace", async () => {
    // Com uma string como substituto, `.replace` lê `$$` como "um $" (e `$&`
    // como o trecho casado). O título é do usuário: tem de sair como foi
    // digitado, nos dois idiomas.
    const comCifrao = { ...LEAD, title: "Pacote $$ ouro" } as Lead;

    await abrirConfirmacao(comCifrao);
    expect(await screen.findByText('Excluir "Pacote $$ ouro"?')).toBeTruthy();
    cleanup();

    idioma.atual = "es";
    await abrirConfirmacao(comCifrao);
    expect(await screen.findByText('¿Eliminar "Pacote $$ ouro"?')).toBeTruthy();
  });

  it("a chave é a frase inteira, nos dois idiomas, com o título no lugar", () => {
    // A fonte única: uma chave só, e ela é a pergunta completa — não o verbo
    // solto que o componente colava num `"?"`.
    expect(traduzir('Excluir "{titulo}"?', "pt-BR")).toBe('Excluir "{titulo}"?');
    expect(traduzir('Excluir "{titulo}"?', "es")).toBe('¿Eliminar "{titulo}"?');
    // A concatenação antiga não traduzia nada: o verbo sozinho não carrega a
    // frase, e é isso que deixava a tela em espanhol sem o "¿".
    expect(traduzir("Excluir", "es")).toBe("Eliminar");
  });
});
