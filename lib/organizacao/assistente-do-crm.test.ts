import { describe, expect, it, vi } from "vitest";

import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { createAdminClient } from "@/lib/supabase/admin";
import { bancoDeDuasEmpresas } from "@/tests/helpers/postgrest-de-duas-empresas";
import { capacidadesLigadas } from "./capacidades";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

describe("ativação da IA dos editores", () => {
  it("só o booleano true e o módulo instalado habilitam a capacidade", () => {
    for (const enabled of [null, false, "true", 1, undefined]) {
      expect(capacidadesLigadas({ assistente_do_crm: { enabled } }, ["studio"])).not.toContain(
        "assistente_do_crm",
      );
    }
    expect(capacidadesLigadas({ assistente_do_crm: { enabled: true } }, [])).not.toContain(
      "assistente_do_crm",
    );
  });

  it("a leitura do servidor distingue duas empresas na mesma instalação e recusa uma empresa ausente", async () => {
    const banco = bancoDeDuasEmpresas({
      modulos_instalados: [{ modulo: "studio", estado: "ativo" }],
      organizations: [
        { id: "empresa-a", settings: { assistente_do_crm: { enabled: true } } },
        { id: "empresa-b", settings: {} },
      ],
    });
    vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
    expect(await assistenteHabilitado("empresa-a")).toBe(true);
    expect(await assistenteHabilitado("empresa-b")).toBe(false);
    expect(await assistenteHabilitado("empresa-ausente")).toBe(false);
  });
});
