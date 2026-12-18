import { es, fr, ptBR } from "date-fns/locale";
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { rotuloDaEspera } from "@/lib/inbox/comando-da-conversa";

const AGORA = new Date("2026-12-16T12:00:00Z");
const DESDE = "2026-12-16T11:55:00Z";

describe("a espera na fila, por idioma", () => {
  it("em francês diz « depuis », nunca « il y a »", () => {
    expect(rotuloDaEspera(DESDE, AGORA, (texto) => traduzir(texto, "fr"), fr)).toBe(
      "En attente depuis 5 minutes",
    );
  });

  it("português e espanhol seguem como eram", () => {
    expect(rotuloDaEspera(DESDE, AGORA, (texto) => texto, ptBR)).toBe("Aguardando há 5 minutos");
    expect(rotuloDaEspera(DESDE, AGORA, (texto) => traduzir(texto, "es"), es)).toContain("hace 5 minutos");
  });
});
