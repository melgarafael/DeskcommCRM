/**
 * A PRÉVIA DO LINK DO CASO (#5377).
 *
 * O robô que monta a prévia chega SEM sessão. O que ele lê é o metadado desta
 * rota: antes vinha a descrição de marketing de `app/layout.tsx` e o título da
 * tela de login. Aqui se prova o que a prévia passa a dizer — e, sobretudo, o
 * que ela nunca diz: nome de cliente e assunto.
 */
import { describe, expect, it } from "vitest";

import { DESCRICAO_DO_CASO, metadadosDoCaso } from "@/lib/escalacao/metadados-do-caso";

const CASO = "0b1f7a2e-0000-4000-8000-000000000000";

describe("metadadosDoCaso", () => {
  it("o título é o código do caso, não o nome da tela de login", () => {
    const m = metadadosDoCaso(CASO);
    expect(m.title).toBe("Caso #0B1F");
    expect(m.title).not.toContain("Entrar");
    expect(m.openGraph.title).toBe("Caso #0B1F");
  });

  it("a descrição é fixa — nada do cliente, nada do assunto", () => {
    expect(metadadosDoCaso(CASO).description).toBe(DESCRICAO_DO_CASO);
    expect(DESCRICAO_DO_CASO).toBe("Abra no CRM para responder.");
    expect(DESCRICAO_DO_CASO.toLowerCase()).not.toContain("whatsapp");
  });

  it("não indexa o link do caso", () => {
    expect(metadadosDoCaso(CASO).robots).toEqual({ index: false, follow: false });
  });

  it("sem id válido a tela continua sendo a lista, sem prometer caso", () => {
    expect(metadadosDoCaso(null).title).toBe("Casos");
    expect(metadadosDoCaso(undefined).title).toBe("Casos");
    expect(metadadosDoCaso("nao-e-uuid").title).toBe("Casos");
  });
});
