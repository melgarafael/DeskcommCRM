import { describe, expect, it } from "vitest";
import { criarTopicoCentral } from "@/lib/assistente-gerencial/mapa/estado";

describe("Canvas Inteligente — etapa inicial", () => {
  it("cria um tópico visual separado dos tipos de follow-up", () => {
    const topico = criarTopicoCentral();
    expect(topico).toEqual({
      id: "topico-central",
      type: "topico",
      position: { x: 300, y: 200 },
      data: { label: "Ideia central" },
    });
  });

  it("retorna um objeto novo, evitando compartilhar mutações entre sessões", () => {
    const primeiro = criarTopicoCentral();
    primeiro.data.label = "Alterado";
    expect(criarTopicoCentral().data.label).toBe("Ideia central");
  });
});
