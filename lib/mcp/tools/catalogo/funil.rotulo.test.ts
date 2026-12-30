/**
 * O rótulo de anotar no negócio tem tradução, como as ferramentas irmãs do funil.
 */
import { describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { TOOLS_FUNIL } from "./funil";

describe("rótulo de crm_add_lead_note", () => {
  it("traduz 'Anotar no negócio' para espanhol", () => {
    const ferramenta = TOOLS_FUNIL.find((item) => item.name === "crm_add_lead_note");
    expect(ferramenta?.rotulo).toBe("Anotar no negócio");
    expect(traduzir(ferramenta?.rotulo ?? "", "es")).toBe("Anotar en el negocio");
  });
});
