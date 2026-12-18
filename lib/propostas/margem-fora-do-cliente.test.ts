import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A margem e o custo do catálogo são do EDITOR. Nada que monta o que o
 * cliente recebe — PDF, prévia, envio, documento, aviso no WhatsApp, resumo
 * comercial, ferramentas da IA e contexto da agenda — pode ler o custo ou
 * importar o cálculo da margem. O teste comportamental do PDF está em
 * `pdf-da-proposta.test.ts`; este é a cerca para a próxima mudança.
 */
const RAIZ = join(__dirname, "..", "..");

function arquivosDe(pasta: string): string[] {
  return readdirSync(join(RAIZ, pasta))
    .filter((nome) => /\.(ts|tsx)$/.test(nome) && !/\.test\.tsx?$/.test(nome))
    .map((nome) => join(pasta, nome));
}

const SAIDAS_PARA_O_CLIENTE = [
  "lib/propostas/pdf-da-proposta.ts",
  "lib/propostas/pdf.tsx",
  "lib/propostas/aviso-no-whatsapp.ts",
  "lib/propostas/aviso-no-whatsapp.handler.ts",
  "lib/propostas/resumo-comercial.ts",
  ...arquivosDe("lib/propostas/documento"),
  "app/api/v1/proposals/[id]/previa/route.ts",
  "app/api/v1/proposals/[id]/send/route.ts",
  "app/api/v1/proposals/[id]/documento/route.ts",
  "app/app/proposals/[id]/_components/DocumentoCanvas.tsx",
  "lib/mcp/tools/propostas.ts",
  "lib/agenda/contexto-do-negocio.ts",
  "lib/agenda/google/contexto-do-negocio.ts",
];

const CUSTO_OU_MARGEM = /custo_cents|custo_catalogo|calcularMargem|propostas\/margem|\bmargem\b/i;

describe("margem da proposta fora do que o cliente recebe", () => {
  it("a lista cobre o PDF, a prévia, o envio e o documento", () => {
    expect(SAIDAS_PARA_O_CLIENTE.length).toBeGreaterThan(10);
  });

  it.each(SAIDAS_PARA_O_CLIENTE)("%s não lê custo nem margem", (arquivo) => {
    const fonte = readFileSync(join(RAIZ, arquivo), "utf8");
    expect(fonte).not.toMatch(CUSTO_OU_MARGEM);
  });
});
