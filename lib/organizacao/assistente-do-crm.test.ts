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

  it.each([
    [false, "todas", ["assistente_do_crm"]],
    [true, "todas", ["assistente_do_crm", "recebimento_conectado"]],
    [true, "desligado", ["recebimento_conectado"]],
    [true, null, ["recebimento_conectado"]],
    [false, "individual", []],
  ] as const)("separa recebimento=%s da política de IA=%s", (recebimento, politica, esperado) => {
    const modulos = ["studio", "link_de_pagamento"] as const;
    expect(capacidadesLigadas({}, modulos, false, false, recebimento, politica)).toEqual(esperado);
  });

  it("liga por padrão para quem não escolheu e respeita a recusa de outra empresa", async () => {
    const banco = bancoDeDuasEmpresas({
      platform_config: [{ chave: "ASSISTENTE_CRM_ATIVACAO", valor: "todas" }],
      modulos_instalados: [{ modulo: "studio", estado: "ativo" }],
      organizations: [
        { id: "nova", settings: {} },
        { id: "recusou", settings: { assistente_do_crm: { enabled: false } } },
        { id: "aceitou", settings: { assistente_do_crm: { enabled: true } } },
      ],
    });
    vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
    expect(await assistenteHabilitado("nova")).toBe(true);
    expect(await assistenteHabilitado("recusou")).toBe(false);
    expect(await assistenteHabilitado("aceitou")).toBe(true);
    expect(await assistenteHabilitado("ausente")).toBe(false);
    expect(banco.escritas()).toHaveLength(0);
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
