/**
 * O DIÁLOGO "PUBLICAR V?" FALA PORTUGUÊS, NÃO JARGÃO DE MANUAL.
 *
 * MEDIDO na tela (issue #1694, item 3): a caixa dizia
 * "A versão atual (nenhuma) será marcada como **superseded**", "**Provider:**
 * openai" e "Prompt: **+65 chars**" — inglês e id cru para o dono da clínica.
 *
 * Este teste guarda as frases novas E as que sumiram: o vermelho abaixo é o
 * jargão voltando à tela.
 *
 * A contagem de caracteres do prompt saiu de vez: a caixa mostra o TEXTO que
 * mudou, linha a linha (`tests/unit/caixa-de-publicar-mostra-o-que-mudou.test.tsx`).
 * Os dois últimos casos guardam que ela não volta, nem em português.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PublishConfirmDialog } from "@/app/app/ai/agents/[id]/_components/PublishConfirmDialog";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

function versao(campo: Partial<AgentVersionRow>): AgentVersionRow {
  return {
    id: "v7",
    version_number: 7,
    provider: "anthropic",
    model: "claude-sonnet-5",
    // 100 caracteres: o rascunho de 165 tem 65 a mais.
    system_prompt: "p".repeat(100),
    tool_ids: [],
    ...campo,
  } as AgentVersionRow;
}

function abrir(draft: AgentVersionRow, published: AgentVersionRow | null) {
  render(
    <PublishConfirmDialog
      open
      onOpenChange={() => {}}
      draft={draft}
      published={published}
      onConfirm={() => {}}
      isPending={false}
    />,
  );
  const dialogo = screen.getByRole("alertdialog");
  return dialogo.textContent ?? "";
}

describe("Publicar v? — o texto que o operador lê", () => {
  it("explica a troca de versão sem a palavra superseded", () => {
    const texto = abrir(versao({ version_number: 8 }), versao({}));

    expect(texto, "jargão de status voltou para a tela").not.toMatch(/superseded/i);
    expect(texto).toContain("A versão atual (v7) continua guardada no histórico, mas deixa de atender.");
  });

  it("sem versão publicada, diz que é a primeira e não fala de 'versão atual'", () => {
    const texto = abrir(versao({ version_number: 1 }), null);

    expect(texto).not.toMatch(/superseded/i);
    expect(texto, "a v1 não tem versão atual para 'deixar de atender'").not.toContain("(nenhuma)");
    expect(texto).not.toContain("deixa de atender");
    expect(texto).toContain("É a primeira publicação deste agente.");
  });

  it("mostra a EMPRESA pelo nome que o operador conhece, não o id cru", () => {
    const texto = abrir(
      versao({ version_number: 8, provider: "openai", model: "gpt-5-mini" }),
      versao({}),
    );

    expect(texto, "o rótulo em inglês voltou").not.toContain("Provider:");
    expect(texto).not.toMatch(/\bprovider\b/i);
    expect(texto).toContain("Empresa:");
    expect(texto).toContain("Anthropic (Claude) → OpenAI (GPT)");
  });

  it("prompt que cresceu aparece como TEXTO que saiu e que entrou, não como contagem", () => {
    const texto = abrir(
      versao({ version_number: 8, system_prompt: "p".repeat(165) }),
      versao({}),
    );

    expect(texto, "'chars' voltou ao diálogo").not.toMatch(/chars/i);
    expect(texto, "a contagem voltou no lugar do texto").not.toMatch(/\b65\b|caracteres/);
    expect(texto).toContain(`- ${"p".repeat(100)}`);
    expect(texto).toContain(`+ ${"p".repeat(165)}`);
  });

  it("prompt encurtado: idem, sem sinal negativo solto", () => {
    const texto = abrir(versao({ version_number: 8 }), versao({ system_prompt: "p".repeat(165) }));

    expect(texto).not.toMatch(/-65|caracteres/);
    expect(texto).toContain(`- ${"p".repeat(165)}`);
    expect(texto).toContain(`+ ${"p".repeat(100)}`);
  });
});
