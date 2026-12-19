import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/app/actions/settings/updatePipelineConfig", () => ({
  updatePipelineConfig: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./_stages", () => ({ StagesSection: () => null, ancoraDasEtapas: () => "etapas" }));
vi.mock("./_mapping", () => ({ AgentMappingSection: () => null, ancoraDoMapeamento: () => "mapeamento" }));

window.HTMLElement.prototype.scrollIntoView = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

import { PipelinesClient, type PipelineRow } from "./_client";

/**
 * FORK — O VOCABULÁRIO DE FÁBRICA APARECE NO IDIOMA DE QUEM LÊ.
 *
 * O DEFAULT de `crm_pipelines.vocabulary` (migration 9080) grava
 * `Contato`/`Negócio`/`Ganho`/`Perdido` em português em TODO funil novo. O
 * editor mostrava esse valor salvo cru: quem usa a interface em espanhol via
 * "Contato" e "Negócio" nos campos — e, ao salvar, regravava o português.
 * Nome próprio (que não é chave do dicionário) sai como foi escrito.
 */
function funil(vocabulary: PipelineRow["vocabulary"]): PipelineRow {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Matrículas",
    slug: "matriculas",
    vocabulary,
    settings: {},
  } as PipelineRow;
}

function montar(vocabulary: PipelineRow["vocabulary"], idioma: string) {
  render(
    <IdiomaProvider locale={idioma}>
      <PipelinesClient pipelines={[funil(vocabulary)]} podeEditarConfig />
    </IdiomaProvider>,
  );
  for (const b of screen.queryAllByRole("button", { name: /vocabul/i })) fireEvent.click(b);
  return screen.getAllByRole("textbox").map((el) => (el as HTMLInputElement).value);
}

const DE_FABRICA = { lead: "Contato", deal: "Negócio", won: "Ganho", lost: "Perdido" };

describe("editor do funil — vocabulário no idioma", () => {
  it("em espanhol, o vocabulário de fábrica salvo aparece traduzido", () => {
    const valores = montar(DE_FABRICA, "es");
    expect(valores).toEqual(expect.arrayContaining(["Contacto", "Negocio", "Ganado", "Perdido"]));
    expect(valores).not.toContain("Contato");
    expect(valores).not.toContain("Negócio");
  });

  it("um nome próprio sai como foi escrito", () => {
    const valores = montar({ lead: "Prospecto", deal: "Matrícula", won: "Inscrito", lost: "Perdido" }, "es");
    expect(valores).toEqual(expect.arrayContaining(["Prospecto", "Matrícula", "Inscrito"]));
  });

  it("em português, nada muda", () => {
    const valores = montar(DE_FABRICA, "pt-BR");
    expect(valores).toEqual(expect.arrayContaining(["Contato", "Negócio", "Ganho", "Perdido"]));
  });
});
