/**
 * A opção "A IA preenche este campo" (#5317) na PONTE REAL (`pickToolsFromMcp`):
 * a decisão do #5456 (item 3) é que a caixa NÃO acrescenta ferramenta de
 * escrita ao agente. Sem `crm_update_lead` na versão publicada, o conjunto fica
 * igual; com a ferramenta já publicada, a descrição que o modelo lê nomeia a
 * chave do funil.
 *
 * Fica separado do `ficha-que-a-ia-preenche.test.ts` porque este importa a
 * ponte inteira (pacotes de terceiros) e aquele é CERCA (roda no projeto
 * `cercas`, sem jsdom, junto das guardas estruturais).
 */
import { describe, expect, it } from "vitest";

import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";
import type { CustomFieldDef } from "@/lib/schemas/settings";

import { FERRAMENTA_DA_FICHA } from "./ficha-que-a-ia-preenche";

const CAMPOS: readonly CustomFieldDef[] = [
  {
    key: "bairro_da_obra",
    label: "Bairro da obra",
    type: "text",
    ia_preenche: true,
    ia_preenche_quando: "quando o cliente disser onde a obra fica",
  },
];

function montar(toolIds: string[], camposQueAIAPreenche: readonly CustomFieldDef[]) {
  const ctx = {
    organizationId: "11111111-1111-1111-1111-111111111111",
    actor: { kind: "agent", id: "22222222-2222-2222-2222-222222222222" },
    requestId: "job-1",
  } as unknown as McpContext;
  const auth = {
    organizationId: ctx.organizationId,
    role: "agent",
    actor: ctx.actor,
    apiTokenId: null,
    scopes: ["mcp:read", "mcp:write"],
  } as unknown as McpAuthResult;
  return pickToolsFromMcp({
    supabase: {} as never,
    ctx,
    auth,
    toolIds,
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
    pipelineIds: [],
    camposQueAIAPreenche,
  });
}

describe("#5456 item 3 — a ponte não acrescenta ferramenta de escrita", () => {
  it("DESLIGADA: a ferramenta da ficha não existe no turno", () => {
    expect(montar(["crm_get_lead"], [])[FERRAMENTA_DA_FICHA]).toBeUndefined();
  });

  it("LIGADA sem a ferramenta publicada: o conjunto fica igual, sem crm_update_lead", () => {
    const tools = montar(["crm_get_lead"], CAMPOS);
    expect(tools[FERRAMENTA_DA_FICHA]).toBeUndefined();
    expect(Object.keys(tools)).toEqual(["crm_get_lead"]);
  });

  it("LIGADA com a ferramenta publicada: a descrição nomeia a chave do funil", () => {
    const tools = montar(["crm_get_lead", FERRAMENTA_DA_FICHA], CAMPOS);
    const ferramentaDaFicha = tools[FERRAMENTA_DA_FICHA];
    if (ferramentaDaFicha === undefined) {
      throw new Error(`${FERRAMENTA_DA_FICHA} sumiu do turno com a opção ligada`);
    }
    expect(ferramentaDaFicha.description).toContain('custom_fields["bairro_da_obra"]');
    expect(ferramentaDaFicha.description).toContain("use o id do contexto; não pergunte ao cliente");
  });
});
