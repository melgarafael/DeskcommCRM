import { describe, expect, it, vi } from "vitest";

import { ehUrlDeInicioMcp, urlDeInicioMcp } from "@/lib/mcp/servidor-externo/do-agente/enderecos";

vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_APP_URL: "https://crm.example:8443/atendimento/" },
}));

describe("limite da exceção de OAuth por contato (#7082)", () => {
  const link = urlDeInicioMcp("A".repeat(43));

  it("reconhece o endereço da instalação com porta e prefixo de caminho", () => {
    expect(ehUrlDeInicioMcp(link)).toBe(true);
  });

  it.each([
    link.replace("https:", "http:"),
    link.replace("crm.example", "crm.example.outro.example"),
    link.replace("crm.example", "aluno@crm.example"),
    link.replace(":8443", ":9443"),
    link.replace("/atendimento", ""),
    link.replace("/atendimento", "/outra"),
    link.replace("/iniciar/", "/iniciar/../iniciar/"),
    link.replace("/iniciar/", "/iniciar/%41").slice(0, -1),
  ])("recusa alterações ao endereço emitido mesmo com um código de aparência válida: %s", (url) => {
    expect(ehUrlDeInicioMcp(url)).toBe(false);
  });
});
