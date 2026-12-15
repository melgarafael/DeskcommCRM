import { describe, expect, it } from "vitest";

import { atendimentoConfigPatchSchema, mesclarSettingsDeAtendimento } from "@/lib/schemas/routing";
import {
  crmSettingsSchema,
  esconderContatosDeOutrosVendedoresLigado,
} from "@/lib/schemas/settings";

/**
 * #4381 — a opção "esconder contatos de outros vendedores" no PATCH de
 * Distribuição de atendimento.
 *
 * O banco (policy de `contacts`) lê `settings.crm.esconder_contatos_de_outros_vendedores`
 * com a régua "só o `true` explícito liga". Esta fatia prende a outra ponta:
 * o schema aceita a chave como OPCIONAL (cliente antigo não liga/desliga por
 * omissão) e a mescla grava DENTRO de `settings.crm`, sem apagar as outras
 * regras de contato nem as chaves de topo do `settings`.
 */

const base = { mode: "round_robin", max_retries: 5, backoff_seconds: 60 } as const;

describe("#4381 — PATCH da opção de esconder contatos", () => {
  it("a chave é OPCIONAL: um corpo antigo continua válido e não mexe na opção", () => {
    const input = atendimentoConfigPatchSchema.parse(base);
    expect(input.esconder_contatos_de_outros_vendedores).toBeUndefined();

    const { settings } = mesclarSettingsDeAtendimento(
      { crm: { esconder_contatos_de_outros_vendedores: true, telefone_de_ficha_vazia: true } },
      input,
    );
    expect(
      (settings.crm as Record<string, unknown>).esconder_contatos_de_outros_vendedores,
      "omissão não pode desligar a opção já gravada",
    ).toBe(true);
  });

  it("ligar grava true DENTRO de settings.crm e preserva as outras regras de contato", () => {
    const { settings } = mesclarSettingsDeAtendimento(
      {
        provedor_ia: "openai",
        crm: { telefone_de_ficha_vazia: true, tags: ["vip"] },
        routing: { mode: "manual" },
      },
      atendimentoConfigPatchSchema.parse({
        ...base,
        visibility_mode: "own",
        esconder_contatos_de_outros_vendedores: true,
      }),
    );

    expect(settings.provedor_ia, "a mescla não pode apagar chaves de topo").toBe("openai");
    const crm = settings.crm as Record<string, unknown>;
    expect(crm.esconder_contatos_de_outros_vendedores).toBe(true);
    expect(crm.telefone_de_ficha_vazia, "regra vizinha apagada").toBe(true);
    expect(crm.tags).toEqual(["vip"]);
    expect(settings.visibility_mode).toBe("own");
  });

  it("desmarcar grava false EXPLÍCITO (é decisão, não omissão)", () => {
    const { settings } = mesclarSettingsDeAtendimento(
      { crm: { esconder_contatos_de_outros_vendedores: true } },
      atendimentoConfigPatchSchema.parse({
        ...base,
        esconder_contatos_de_outros_vendedores: false,
      }),
    );
    expect((settings.crm as Record<string, unknown>).esconder_contatos_de_outros_vendedores).toBe(false);
  });

  it("a régua de leitura é a mesma do banco: só o booleano true liga", () => {
    expect(esconderContatosDeOutrosVendedoresLigado({})).toBe(false);
    expect(esconderContatosDeOutrosVendedoresLigado({ crm: {} })).toBe(false);
    expect(
      esconderContatosDeOutrosVendedoresLigado({ crm: { esconder_contatos_de_outros_vendedores: false } }),
    ).toBe(false);
    expect(
      esconderContatosDeOutrosVendedoresLigado({ crm: { esconder_contatos_de_outros_vendedores: "true" } }),
    ).toBe(false);
    expect(
      esconderContatosDeOutrosVendedoresLigado({ crm: { esconder_contatos_de_outros_vendedores: true } }),
    ).toBe(true);
  });

  it("o schema de CRM continua aceitando settings antigos sem a chave", () => {
    expect(crmSettingsSchema.parse({ cliente_pela_venda: true }).esconder_contatos_de_outros_vendedores).toBe(
      false,
    );
  });
});
