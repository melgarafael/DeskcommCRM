import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { preencherCarteiraVaziaAoAssumir } from "./preenche-ao-assumir";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const entrada = {
  organizationId: "org-a",
  contactId: "contato-a",
  atorId: "atendente-a",
  requestId: "requisicao",
};

type Contato = {
  carteira_user_id: string | null;
  is_personal: boolean | null;
  is_merged_into: string | null;
};

function bancoComContato(
  contato: Contato | null,
  opcoes: {
    erroDeLeitura?: boolean;
    erroDaFuncao?: boolean;
    /** `settings` da empresa; o padrão é a opção LIGADA. */
    settings?: unknown;
  } = {},
) {
  const filtros: Array<[string, unknown]> = [];
  const maybeSingle = vi.fn(async () =>
    opcoes.erroDeLeitura
      ? { data: null, error: { message: "banco fora" } }
      : { data: contato, error: null },
  );
  const consulta: Record<string, unknown> = {};
  consulta.select = vi.fn(() => consulta);
  consulta.eq = vi.fn((coluna: string, valor: unknown) => {
    filtros.push([coluna, valor]);
    return consulta;
  });
  consulta.maybeSingle = maybeSingle;
  const rpc = vi.fn(async () =>
    opcoes.erroDaFuncao
      ? { data: null, error: { message: "carteira_fora_da_posse" } }
      : { data: null, error: null },
  );
  const settings =
    opcoes.settings !== undefined
      ? opcoes.settings
      : { routing: { claim_fills_empty_carteira: true } };
  const consultaDaEmpresa: Record<string, unknown> = {};
  consultaDaEmpresa.select = vi.fn(() => consultaDaEmpresa);
  consultaDaEmpresa.eq = vi.fn(() => consultaDaEmpresa);
  consultaDaEmpresa.maybeSingle = vi.fn(async () => ({ data: { settings }, error: null }));
  const from = vi.fn((tabela: string) => (tabela === "organizations" ? consultaDaEmpresa : consulta));
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as never);
  return { from, rpc, filtros };
}

const semDono: Contato = { carteira_user_id: null, is_personal: false, is_merged_into: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("o interruptor da empresa (desligado de fábrica)", () => {
  it.each([
    ["chave ausente", {}],
    ["routing sem a chave", { routing: { mode: "manual" } }],
    ["chave desligada", { routing: { claim_fills_empty_carteira: false } }],
    ["chave em texto", { routing: { claim_fills_empty_carteira: "true" } }],
    ["settings nulo", null],
  ])("%s: não grava carteira nenhuma", async (_nome, settings) => {
    const { rpc } = bancoComContato(semDono, { settings });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("ligado: grava, como antes", async () => {
    const { rpc } = bancoComContato(semDono, {
      settings: { routing: { claim_fills_empty_carteira: true } },
    });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("assumir dá carteira ao cliente que não tinha", () => {
  it("cliente SEM carteira: quem assumiu vira o dono, pela porta única, e fica o rastro", async () => {
    const { rpc, filtros } = bancoComContato(semDono);

    await preencherCarteiraVaziaAoAssumir(entrada);

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("fn_definir_carteira_do_cliente", {
      p_org: "org-a",
      p_actor: "atendente-a",
      p_contact: "contato-a",
      p_dono: "atendente-a",
      p_origem: "manual",
    });
    // A leitura é sempre da organização da conversa (service role não tem RLS).
    expect(filtros).toContainEqual(["organization_id", "org-a"]);
    expect(filtros).toContainEqual(["id", "contato-a"]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contact.carteira_changed",
        resourceId: "contato-a",
        metadata: expect.objectContaining({ antes: null, depois: "atendente-a", motivo: "assumiu_a_conversa" }),
      }),
    );
  });

  it("cliente que JÁ tem carteira — de um colega ou do próprio atendente — não é tocado", async () => {
    for (const dono of ["colega-b", "atendente-a"]) {
      const { rpc } = bancoComContato({ ...semDono, carteira_user_id: dono });
      await preencherCarteiraVaziaAoAssumir(entrada);
      expect(rpc).not.toHaveBeenCalled();
    }
    expect(audit).not.toHaveBeenCalled();
  });

  it("contato pessoal e contato mesclado em outra ficha ficam de fora", async () => {
    for (const contato of [
      { ...semDono, is_personal: true },
      { ...semDono, is_merged_into: "outra-ficha" },
    ]) {
      const { rpc } = bancoComContato(contato);
      await preencherCarteiraVaziaAoAssumir(entrada);
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("conversa sem contato, ou contato que não existe nesta organização: nada a fazer", async () => {
    const { rpc } = bancoComContato(null);
    await preencherCarteiraVaziaAoAssumir({ ...entrada, contactId: null });
    await preencherCarteiraVaziaAoAssumir({ ...entrada, contactId: undefined });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a recusa da função do banco (posse) e a falha de leitura NUNCA viram erro do assumir", async () => {
    const recusada = bancoComContato(semDono, { erroDaFuncao: true });
    await expect(preencherCarteiraVaziaAoAssumir(entrada)).resolves.toBeUndefined();
    expect(recusada.rpc).toHaveBeenCalledTimes(1);
    // Recusou: não há mudança de carteira para auditar.
    expect(audit).not.toHaveBeenCalled();

    bancoComContato(semDono, { erroDeLeitura: true });
    await expect(preencherCarteiraVaziaAoAssumir(entrada)).resolves.toBeUndefined();
  });
});
