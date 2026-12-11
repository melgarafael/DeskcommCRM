import { describe, expect, it } from "vitest";

import { bancoDeDuasEmpresas } from "@/tests/helpers/postgrest-de-duas-empresas";
import { capacidadesDaOrganizacao, capacidadesLigadas } from "./capacidades";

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
    const ler = (org: string) => capacidadesDaOrganizacao(banco.cliente as never, org);
    expect(await ler("empresa-a")).toContain("assistente_do_crm");
    expect(await ler("empresa-b")).not.toContain("assistente_do_crm");
    expect(await ler("empresa-ausente")).not.toContain("assistente_do_crm");
  });
});
