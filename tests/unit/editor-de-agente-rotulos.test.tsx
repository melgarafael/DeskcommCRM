/**
 * EDITOR DO AGENTE DE VOZ: O NOME DE TRÊS CAMPOS ESTÁ LIGADO AO CAMPO (#7149).
 *
 * "Trechos buscados", "Limiar de semelhança" (aba RAG) e "Velocidade da fala"
 * (aba Voz) tinham o nome solto em cima do campo. Clicar no nome não levava o
 * cursor ao campo, e o leitor de tela não dizia qual campo era qual. O caso
 * abre cada aba, procura o campo pelo nome completo que aparece na tela, clica
 * no nome e confere que o foco foi para o campo certo.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/components/ai/GuardrailsEditor", () => ({ GuardrailsEditor: () => null }));
vi.mock("@/components/ai/SystemPromptEditor", () => ({ SystemPromptEditor: () => null }));

import { AgentEditor } from "@/components/ai/AgentEditor";
import type { AgentRow } from "@/hooks/ai/useAgent";

const { AGENTE } = vi.hoisted(() => ({
  AGENTE: {
    id: "55555555-5555-4555-8555-555555555555",
    organization_id: "33333333-3333-4333-8333-333333333333",
    name: "Recepção por voz",
    description: "atende quem liga",
    model: "anthropic/claude-sonnet-4-6",
    system_prompt: "Você é a recepção da clínica.",
    is_active: true,
    is_default: false,
    config: {},
    guardrails: [],
    channel: "voice",
    active_kb_version_id: null,
    kind: "mcp_agent",
    priority: 1,
    published_version_id: null,
    archived_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as AgentRow,
}));

vi.mock("@/hooks/ai/useAgent", () => ({
  useAgent: () => ({ data: AGENTE }),
  useUpdateAgent: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

afterEach(cleanup);

function editor() {
  render(<AgentEditor agentId={AGENTE.id} initialData={AGENTE} />);
}

describe("editor do agente de voz: nomes dos campos ligados (#7149)", () => {
  it.each([
    ["RAG", "Trechos buscados (1–20)", "5"],
    ["RAG", "Limiar de semelhança (0–1)", "0.4"],
    ["Voz", "Velocidade da fala (0,25–1,5)", "0.85"],
  ] as const)("na aba %s, clicar em «%s» leva ao campo certo", async (aba, nome, valor) => {
    editor();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: aba }));

    const campo = screen.getByLabelText(nome);
    expect(campo).toHaveValue(Number(valor));

    await user.click(screen.getByText(nome));
    expect(campo).toHaveFocus();
  });

  it("os três nomes levam a campos diferentes", async () => {
    editor();
    const user = userEvent.setup();

    await user.click(screen.getByRole("tab", { name: "RAG" }));
    const trechos = screen.getByLabelText("Trechos buscados (1–20)");
    const limiar = screen.getByLabelText("Limiar de semelhança (0–1)");

    await user.click(screen.getByRole("tab", { name: "Voz" }));
    const velocidade = screen.getByLabelText("Velocidade da fala (0,25–1,5)");

    expect(trechos).not.toBe(limiar);
    expect(limiar).not.toBe(velocidade);
    expect(trechos).not.toBe(velocidade);
  });
});
