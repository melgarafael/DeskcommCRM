import { describe, expect, it } from "vitest";

import { instrucaoDeFechamento } from "@/lib/agent-engine/agent/abertura/checkpoint";
import { diretivaDeIdioma, ferramentasNoIdioma } from "@/lib/agent-engine/agent/idioma-do-turno";
import {
  AGENT_TOOL_DEFS,
  esquemaDaNotaDoLead,
  SCHEDULE_FOLLOWUP_COM_NEGOCIO,
} from "@/lib/agent-engine/agent/inbound-turn";
import { instrucaoDeIdioma } from "@/lib/assistente-gerencial/textos";
import { traduzir } from "@/lib/i18n/dicionario";
import { CATALOGO_DA_INSTALACAO } from "@/lib/instalacao/catalogo";

describe("turco na administração e na memória do agente", () => {
  it("cobre os campos dinâmicos, inclusive as instruções de troca fora do painel", () => {
    for (const chave of CATALOGO_DA_INSTALACAO) {
      for (const texto of [chave.rotulo, chave.explicacao, chave.comoTrocar]) {
        if (texto) expect(traduzir(texto, "tr"), texto).not.toBe(texto);
      }
    }
  });

  it("traduz as ferramentas e a variante de acompanhamento com negócio", () => {
    const base = { ...AGENT_TOOL_DEFS, comNegocio: SCHEDULE_FOLLOWUP_COM_NEGOCIO };
    const tools = ferramentasNoIdioma(base, "tr");
    for (const [nome, original] of Object.entries(base)) {
      const tool = tools[nome];
      if (!tool) throw new Error(`Ferramenta ausente: ${nome}`);
      expect(tool.description, nome).not.toBe(original.description);
      expect(tool.inputSchema).toBe(original.inputSchema);
    }
    expect(tools.save_lead_note?.description).toContain("headline ve body alanlarını Türkçe yaz");
  });

  it("separa o idioma do cliente do idioma das notas sem alterar o contrato de gravação", () => {
    const nota = esquemaDaNotaDoLead("tr");
    expect(nota.shape.headline.description).toContain("Türkçe");
    expect(nota.shape.body.description).toContain("Türkçe");
    const dados = { headline: "10 m² dolomit", body: "Teslim yeri belirsiz.", supersedes: ["n1"] };
    expect(nota.parse(dados)).toEqual(dados);
    expect(AGENT_TOOL_DEFS.save_lead_note.inputSchema.shape.headline.description).toContain("linha curta");
    expect(diretivaDeIdioma("tr")).toContain("Müşterinin yazdığı dili izle");
    expect(diretivaDeIdioma("tr")).toContain("save_lead_note için headline ve body");
    expect(instrucaoDeFechamento("tr")).toMatch(/rolling_summary.*Türkçe yaz/);
    expect(instrucaoDeIdioma("tr")).toContain("Türkçe");
    expect(instrucaoDeIdioma("es")).toContain("espanhol");
    expect(instrucaoDeIdioma()).toContain("português brasileiro");
  });
});
