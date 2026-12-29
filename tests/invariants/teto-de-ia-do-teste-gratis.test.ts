import { beforeAll, describe, expect, it } from "vitest";

import { tetoDeIaEmVigor } from "@/lib/cobranca/planos";

import { sql } from "./gov-helpers";
import { assinar, chaveDeCobranca, comoServidor, criarOrg, criarPlano, erroDe, uuid, valor } from "./cobranca-helpers";

/**
 * O teto de IA próprio do teste grátis. Quem corta é
 * `fn_limite_do_plano`; `tetoDeIaEmVigor` alimenta a tela e o aviso de 80%. Aqui
 * as duas são perguntadas pelas MESMAS linhas — se divergirem, a tela promete um
 * número e o motor corta em outro.
 */
const P = "c0b98370-0000-4000-8000";
const ORG = uuid(P, 1);
const PLANO = uuid(P, 101);

const limiteNoBanco = () => {
  const v = valor(comoServidor(`select coalesce(public.fn_limite_do_plano('${ORG}', 'ia_usd_cents')::text, 'nulo')`));
  return v === "nulo" ? null : Number(v);
};
const ouNulo = (n: number | null) => (n === null ? "null" : String(n));

beforeAll(() => {
  criarOrg(ORG, "teto-do-teste");
  criarPlano({ id: PLANO, nome: "Básico", tetoIaUsdCents: 5700 });
  assinar(ORG, PLANO);
  chaveDeCobranca("ligado");
});

describe("teto de IA no teste grátis", () => {
  it.each([
    ["teste sem assinatura: vale o do teste", 5700, 1500, "trial", 0, 1500],
    ["⭐ assinou no meio do teste: vale o do plano na hora", 5700, 1500, "trial", 1, 5700],
    ["ativa: vale o do plano", 5700, 1500, "ativa", 1, 5700],
    ["sem teto de teste: nada muda", 5700, null, "trial", 0, 5700],
    ["plano sem teto, teste com teto", null, 1500, "trial", 0, 1500],
    ["o do teste nunca AUMENTA o do plano", 1000, 1500, "trial", 0, 1000],
    ["nenhum dos dois: sem limite", null, null, "trial", 0, null],
  ] as const)("%s", (_caso, doPlano, doTeste, estado, vivas, esperado) => {
    sql(`
      update public.cobranca_planos set teto_ia_usd_cents = ${ouNulo(doPlano)}, teto_ia_teste_usd_cents = ${ouNulo(doTeste)} where id = '${PLANO}';
      update public.cobranca_assinaturas set estado = '${estado}', assinaturas_vivas = ${vivas} where organization_id = '${ORG}';
    `);
    expect(limiteNoBanco()).toBe(esperado);
    expect(tetoDeIaEmVigor({ teto_ia_usd_cents: doPlano, teto_ia_teste_usd_cents: doTeste }, { estado, assinaturas_vivas: vivas })).toBe(esperado);
  });

  it("teto de teste abaixo de US$ 1 é recusado pelo banco, como o do plano", () => {
    expect(erroDe(`update public.cobranca_planos set teto_ia_teste_usd_cents = 99 where id = '${PLANO}';`)).toContain(
      "cobranca_planos_teto_ia_teste_minimo",
    );
  });
});
