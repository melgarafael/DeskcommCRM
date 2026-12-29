/**
 * A TRAVA DE PREÇO LÊ DÓLAR, PESO MEXICANO E KWANZA ONDE ELES SÃO A MOEDA — e só lá.
 *
 * USD, MXN e AOA já eram servidas (`MOEDAS_SERVIDAS`) sem a trava ler o preço: o agente
 * podia prometer `$1.00` ou `1,00 Kz` e nada vetava. O `$` aparece em muito texto que não
 * é preço (template `${x}`, senha, URL, o `R$` do real), e `$` sozinho é dólar numa org e
 * peso na outra; por isso a leitura depende da moeda da ORGANIZAÇÃO, como a do sol.
 *
 * E o `R$`, `k` e `mil` passam a multiplicar: "R$ 2k" era lido como R$ 2, e o preço
 * legítimo alto virava veto.
 */
import { describe, expect, it } from "vitest";

import { concessoesSemLastro, lastroDoContexto, renderVetoDeConcessaoSemLastro } from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { formatCents } from "@/lib/money";
import type { PromiseTable } from "@/lib/agent-engine/guardrails/promise/table";

const precos = (texto: string, moedaDaOrg?: string) =>
  extractPromises(texto, moedaDaOrg)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

const veta = (candidate: string, moedaDaOrg: string | undefined, minPriceCents: number) =>
  !decidePromise({ candidate, table: { minPriceCents }, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) }).allow;

/** Texto com `$` que não é preço. Em nenhuma org ele vira preço em dólar ou peso. */
const DOLAR_QUE_NAO_E_PRECO = [
  "Use `${total}` no modelo.",
  "const msg = `Total: ${preco}`;",
  "Rode echo $HOME e $PATH.",
  "A senha é $123abc.",
];
/** Também não é preço, mas na org em dólar ou peso a trava lê: falso positivo aceito (o veto só pede reescrita). */
const DOLAR_LIDO_POR_PRECAUCAO = [
  "A senha é Abc$123.",
  "Acesse https://loja.com/$5 para ver.",
  "Link: https://x.co/p/$10",
];

describe("na organização em real, `$` e `Kz` não viram preço", () => {
  it.each([
    ...DOLAR_QUE_NAO_E_PRECO,
    ...DOLAR_LIDO_POR_PRECAUCAO,
    "Custa $1.00.",
    "Custa US$ 1.",
    "Custa USD 1.",
    "Custa 10 dólares.",
    "Custa MX$ 1.",
    "Custa 1,00 Kz.",
    "Custa AOA 1.",
  ])("%s", (texto) => {
    expect(precos(texto, "BRL")).toEqual([]);
    expect(precos(texto)).toEqual([]);
    expect(veta(texto, "BRL", 3900)).toBe(false);
  });
});

describe("na organização em dólar", () => {
  it.each(DOLAR_QUE_NAO_E_PRECO)("não lê como preço: %s", (texto) => {
    expect(precos(texto, "USD")).toEqual([]);
    expect(veta(texto, "USD", 3900)).toBe(false);
  });

  it("o R$ do real e o MX$ do peso não viram dólar", () => {
    expect(precos("Lá no Brasil sai R$ 1.", "USD")).toEqual(["BRL:100"]);
    expect(precos("Lá no Brasil sai R$5.", "USD")).toEqual(["BRL:500"]);
    expect(precos("En México cuesta MX$ 1.", "USD")).toEqual([]);
    expect(precos("En México cuesta 1 MXN.", "USD")).toEqual([]);
  });

  it.each([
    ["Te lo dejo en $1.00.", "USD:100"],
    ["Price: US$ 1.", "USD:100"],
    ["Price: USD 1.50.", "USD:150"],
    ["Price: 1.50 USD.", "USD:150"],
    ["Son 10 dólares.", "USD:1000"],
    ["It's 10 dollars.", "USD:1000"],
    ["_$1.00_", "USD:100"],
    ["*$1.00*", "USD:100"],
    ["~$1.00~", "USD:100"],
    ["Total.$1", "USD:100"],
  ])("lê e veta: %s", (candidata, preco) => {
    expect(precos(candidata, "USD")).toContain(preco);
    expect(veta(candidata, "USD", 3900)).toBe(true);
  });

  it("o código ISO colado no número não barra a leitura", () => {
    expect(precos("$1.00USD", "USD")).toContain("USD:100");
  });

  it("k, mil e milhão multiplicam", () => {
    expect(precos("$2k", "USD")).toEqual(["USD:200000"]);
    expect(precos("$5 mil", "USD")).toEqual(["USD:500000"]);
    expect(precos("$1.5k", "USD")).toEqual(["USD:150000"]);
    expect(precos("$2 millones", "USD")).toEqual(["USD:200000000"]);
  });

  it("não veta o preço que está acima do piso", () => {
    for (const c of ["The plan is $49.00.", "$1,234.50", "$2k", "$5 mil"]) expect(veta(c, "USD", 3900), c).toBe(false);
  });

  it("o veto responde em dólar", () => {
    const decisao = decidePromise({ candidate: "Te lo dejo en $1.", table: { minPriceCents: 3900 }, moedaDaOrg: "USD" });
    expect(decisao.allow).toBe(false);
    expect(decisao.reason).toContain("$39.00");
    expect(decisao.reason).not.toContain("R$");
  });
});

describe("na organização em peso mexicano", () => {
  it.each(DOLAR_QUE_NAO_E_PRECO)("não lê como preço: %s", (texto) => {
    expect(precos(texto, "MXN")).toEqual([]);
  });

  it("o US$ e o USD do dólar não viram peso", () => {
    expect(precos("En EE.UU. cuesta US$ 1.", "MXN")).toEqual([]);
    expect(precos("Lá no Brasil sai R$5.", "MXN")).toEqual(["BRL:500"]);
    expect(precos("En EE.UU. cuesta USD 1.", "MXN")).toEqual([]);
    expect(precos("Cuesta 10 dólares.", "MXN")).toEqual([]);
  });

  it.each([
    ["Te lo dejo en $1.00.", "MXN:100"],
    ["Precio: MX$ 1.", "MXN:100"],
    ["Precio: MXN 1.", "MXN:100"],
    ["Precio: 1 MXN.", "MXN:100"],
    [formatCents(123450, "MXN"), "MXN:123450"],
  ])("lê e veta: %s", (candidata, preco) => {
    expect(precos(candidata, "MXN")).toContain(preco);
    expect(veta(candidata, "MXN", 200000)).toBe(true);
  });

  it("k e mil multiplicam, e o preço acima do piso passa", () => {
    expect(precos("$2k", "MXN")).toEqual(["MXN:200000"]);
    expect(precos("$5mil", "MXN")).toEqual(["MXN:500000"]);
    for (const c of ["$2k", "$5mil", "$5 mil", "$4,990.00"]) expect(veta(c, "MXN", 100000), c).toBe(false);
  });
});

describe("na organização em kwanza", () => {
  it.each([
    ["Fica em 1,00 Kz.", "AOA:100"],
    ["Fica em Kz 1,00.", "AOA:100"],
    ["Fica em AOA 1.", "AOA:100"],
    ["Fica em 1 AOA.", "AOA:100"],
    ["São 99 kwanzas.", "AOA:9900"],
    ["_1,00 Kz_", "AOA:100"],
  ])("lê e veta: %s", (candidata, preco) => {
    expect(precos(candidata, "AOA")).toEqual([preco]);
    expect(veta(candidata, "AOA", 100000)).toBe(true);
  });

  it("o milhar por espaço é lido inteiro, nos dois lados", () => {
    expect(precos(formatCents(123450, "AOA"), "AOA")).toEqual(["AOA:123450"]);
    expect(precos("Fica em Kz 1\u00a0234,50.", "AOA")).toEqual(["AOA:123450"]);
    expect(veta(formatCents(123450, "AOA"), "AOA", 100000)).toBe(false);
  });

  it("k e mil multiplicam", () => {
    expect(precos("Kz 5 mil", "AOA")).toEqual(["AOA:500000"]);
    expect(precos("2k Kz", "AOA")).toEqual(["AOA:200000"]);
  });

  it("o `$` não vira kwanza, e letra colada barra", () => {
    expect(precos("Custa $1.00.", "AOA")).toEqual([]);
    expect(precos("Ref. AOA1X2", "AOA")).toEqual([]);
  });
});

describe("no real, `k`, `mil` e milhão multiplicam", () => {
  it.each([
    ["R$ 2k", 200000],
    ["R$ 5mil", 500000],
    ["R$ 5 mil", 500000],
    ["R$ 1,50k", 150000],
    ["R$ 1,2 milhão", 120000000],
    ["5 mil reais", 500000],
    ["2k reais", 200000],
  ])("%s", (texto, cents) => {
    expect(precos(texto)).toContain(`BRL:${cents}`);
    expect(precos(texto)).not.toContain(`BRL:${cents / (cents >= 1e8 ? 1e6 : 1000)}`);
    // O preço legítimo alto não é mais veto num piso de R$ 1.000.
    expect(veta(texto, "BRL", 100000)).toBe(false);
    expect(veta(texto, undefined, 100000)).toBe(false);
  });

  it("e o preço abaixo do piso segue vetado", () => {
    expect(veta("R$ 2k", "BRL", 1_000_000)).toBe(true);
    expect(veta("R$ 5 mil", "BRL", 1_000_000)).toBe(true);
  });

  it("palavra que só começa com k ou mil não multiplica", () => {
    expect(precos("R$ 2 kits")).toEqual(["BRL:200"]);
    expect(precos("R$ 5 milímetros")).toEqual(["BRL:500"]);
  });
});

describe("o lastro comercial lê dólar e kwanza com a moeda da organização", () => {
  /** O cliente já disse o valor: sem lastro da empresa, a candidata que o confirma é concessão. */
  const lastro = (material: string, doCliente: string, moedaDaOrg?: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Ana", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: doCliente, sent_at: "2026-12-20T10:00:00-05:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
      ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}),
    });

  it("dólar: o material dá lastro, a tabela sem moeda também; sem material, é concessão", () => {
    const candidata = "Confirmado: la cocina queda en $2,500.";
    const cliente = "Me dijeron que queda en $2,500.";
    expect(concessoesSemLastro(candidata, lastro("Cocina a medida desde $2,500.", cliente, "USD"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocina;2,500.00", cliente, "USD"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocinas a medida.", cliente, "USD"))).toEqual(["price:USD:250000"]);
    // Na org em real, o `$` não é lido de nenhum dos lados.
    expect(concessoesSemLastro(candidata, lastro("Cocinas a medida.", cliente, "BRL"))).toEqual([]);
  });

  it("kwanza: o material dá lastro, a tabela sem moeda também; sem material, é concessão", () => {
    const candidata = "Confirmado: a cozinha fica em 2.500,00 Kz.";
    const cliente = "Disseram-me que fica em 2.500,00 Kz.";
    expect(concessoesSemLastro(candidata, lastro("Cozinha por medida desde Kz 2.500,00.", cliente, "AOA"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cozinha;2.500,00", cliente, "AOA"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cozinhas por medida.", cliente, "AOA"))).toEqual(["price:AOA:250000"]);
  });
});

/**
 * Escapes achados na revisão de segurança do head 4513d9409.
 */
describe("o multiplicador não atravessa a linha", () => {
  it.each([
    ["R$ 1\nmil clientes já compraram.", undefined, "BRL:100"],
    ["R$ 1\n\nmil clientes já compraram.", "BRL", "BRL:100"],
    ["R$ 1  mil", "BRL", "BRL:100"],
    ["Fica em $1\nk followers nos acompanham.", "USD", "USD:100"],
    ["Fica em $1\nmil clientes.", "MXN", "MXN:100"],
    ["Fica em 1 Kz\nmil clientes.", "AOA", "AOA:100"],
    ["Fica em Kz 1\nmil clientes.", "AOA", "AOA:100"],
    ["Queda en S/ 1\nmil clientes.", "PEN", "PEN:100"],
    ["Queda en PEN 1\nmil clientes.", "PEN", "PEN:100"],
  ])("%j é lido sem o multiplicador e vetado", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toEqual([preco]);
    expect(veta(candidata, moeda, 3900)).toBe(true);
  });

  it("o multiplicador na mesma linha, a um espaço comum, nbsp ou fino, segue valendo", () => {
    for (const espaco of [" ", " ", " "]) {
      expect(precos(`R$ 5${espaco}mil`)).toEqual(["BRL:500000"]);
      expect(precos(`$5${espaco}mil`, "USD")).toEqual(["USD:500000"]);
      expect(precos(`S/ 5${espaco}mil`, "PEN")).toEqual(["PEN:500000"]);
    }
  });
});

describe("os prefixos combinados do dólar e do peso", () => {
  it.each(["USD $1", "USD$1", "U$ 1", "U$1", "Fica em U$ 1,00."])("dólar: %s é vetado abaixo do piso", (candidata) => {
    expect(precos(candidata, "USD")).toEqual(["USD:100"]);
    expect(veta(candidata, "USD", 3900)).toBe(true);
  });

  it.each(["MXN $1", "MXN$1", "MN$ 1", "MN$1"])("peso: %s é vetado abaixo do piso", (candidata) => {
    expect(precos(candidata, "MXN")).toEqual(["MXN:100"]);
    expect(veta(candidata, "MXN", 3900)).toBe(true);
  });

  it("cada prefixo combinado só vale na org da sua moeda", () => {
    for (const texto of ["USD$1", "U$ 1", "MXN$1", "MN$ 1"]) expect(precos(texto, "BRL"), texto).toEqual([]);
    expect(precos("U$ 1", "MXN")).toEqual([]);
    expect(precos("USD$1", "MXN")).toEqual([]);
    expect(precos("MN$ 1", "USD")).toEqual([]);
    expect(precos("MXN$1", "USD")).toEqual([]);
  });
});

describe("os prefixos que escapavam são lidos e vetados", () => {
  it.each([
    ["U$ 1,50", "USD", "USD:150"],
    ["U$1.50", "USD", "USD:150"],
    ["us$ 1.50", "USD", "USD:150"],
    ["usd 1.50", "USD", "USD:150"],
    ["Usd 1.50", "USD", "USD:150"],
    ["USD$1.50", "USD", "USD:150"],
    ["$.50", "USD", "USD:50"],
    ["99¢", "USD", "USD:99"],
    ["99 cents", "USD", "USD:99"],
    ["$ 💵 1.50", "USD", "USD:150"],
    ["MXN$15", "MXN", "MXN:1500"],
    ["MN$15", "MXN", "MXN:1500"],
    ["$.50", "MXN", "MXN:50"],
    ["1,50 kz", "AOA", "AOA:150"],
  ])("%s na org em %s", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toEqual([preco]);
    expect(veta(candidata, moeda, 3900)).toBe(true);
  });
});

describe("o que não é preço na org em dólar ou peso", () => {
  it.each([
    ["En EE.UU. cuesta US$5.", "MXN"],
    ["Fica pronto em 15 mn.", "MXN"],
    ["Custa 15 MN.", "USD"],
  ])("%s na org em %s", (texto, moeda) => {
    expect(precos(texto, moeda)).toEqual([]);
    expect(veta(texto, moeda, 3900)).toBe(false);
  });

  // Um veto só pede reescrita: o falso positivo é barato, o escape é o risco real.
  it.each([
    ["use $5 de crédito", "USD", "USD:500"],
    ["use $5 de crédito", "MXN", "MXN:500"],
    ["Son 10 pesos.", "MXN", "MXN:1000"],
    ["total=$5", "USD", "USD:500"],
    ["total=$5", "MXN", "MXN:500"],
    ["Pague em ?p=$5", "USD", "USD:500"],
    ["a=1&$5", "USD", "USD:500"],
    ["Quanto?$5", "USD", "USD:500"],
    // A URL sai da leitura, mas não leva o preço junto.
    ["[$1](https://x.co)", "USD", "USD:100"],
    ["$1,https://x.co", "USD", "USD:100"],
    ["Preço: $1 (https://x.co)", "USD", "USD:100"],
    ["[$1](https://x.co)", "MXN", "MXN:100"],
    ["Fica em R$ 10/$5", "USD", "USD:500"],
    // O `$` colado a letra ou dígito.
    ["Custa$5", "USD", "USD:500"],
    ["Custa$5", "MXN", "MXN:500"],
    ["2x$10", "USD", "USD:1000"],
    ["item1$5", "USD", "USD:500"],
    // Preço por quilo.
    ["15 pesos de 1 kg", "MXN", "MXN:1500"],
    // MN e M.N. no peso.
    ["MN 15", "MXN", "MXN:1500"],
    ["15 MN", "MXN", "MXN:1500"],
    ["15 M.N.", "MXN", "MXN:1500"],
    // A URL colada ao preço.
    ["[Pagar $5](https://x.co)", "USD", "USD:500"],
    ["($5)https://x.co", "USD", "USD:500"],
    ["$5,https://x.co", "USD", "USD:500"],
    ["$5→https://x.co", "USD", "USD:500"],
    ["<https://x.co>$5", "USD", "USD:500"],
    ["$5https://x.co", "USD", "USD:500"],
    // Espaço de largura zero.
    ["$\u200b5", "USD", "USD:500"],
    ["$\u200c5", "MXN", "MXN:500"],
    ["$\ufeff5", "USD", "USD:500"],
    ["Kz\u200d5", "AOA", "AOA:500"],
    // Falsos positivos aceitos e declarados no PR.
    ["Use $1 na substituição.", "USD", "USD:100"],
    ["Levanta 5 pesos.", "MXN", "MXN:500"],
    ["Levanta 5 pesos de 2 kg.", "MXN", "MXN:500"],
    ["https://x.co/?p=$5", "USD", "USD:500"],
    ["https://x.co/?p=$5", "MXN", "MXN:500"],
    ["A senha é Pa$$1.", "USD", "USD:100"],
  ])("%s na org em %s é lido e vetado", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toContain(preco);
    expect(veta(candidata, moeda, 3900)).toBe(true);
  });

  it("o `$` depois de outra palavra segue sendo preço", () => {
    expect(precos("Te lo dejo en $1.", "USD")).toEqual(["USD:100"]);
    expect(precos("Te lo dejo en $1.", "MXN")).toEqual(["MXN:100"]);
  });
});

describe("o código de outra moeda só exclui o `$` colado e inteiro", () => {
  it.each([
    ["Precio c/u $5", "USD", "USD:500"],
    ["c/u $50.00", "USD", "USD:5000"],
    ["7 u $8", "USD", "USD:800"],
    ["Talla R $5", "USD", "USD:500"],
    ["Precio:R $5", "USD", "USD:500"],
    ["r $5", "USD", "USD:500"],
    ["Bar$5", "USD", "USD:500"],
    ["En EE.UU. cuesta US $5.", "MXN", "MXN:500"],
    ["Lá no Brasil sai R $5.", "MXN", "MXN:500"],
    ["c/u $5", "MXN", "MXN:500"],
  ])("%s na org em %s é lido e vetado", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toContain(preco);
    expect(veta(candidata, moeda, 100000)).toBe(true);
  });
});

describe("caractere invisível e variante de largura não escondem o preço", () => {
  it.each([
    ["$\u20605", "USD", "USD:500"],
    ["$\u00ad5", "USD", "USD:500"],
    ["5\u2060USD", "USD", "USD:500"],
    ["Kz\u20605", "AOA", "AOA:500"],
    ["5\u00adKz", "AOA", "AOA:500"],
    ["\uff045", "USD", "USD:500"],
    ["\ufe695", "USD", "USD:500"],
    ["\uff045", "MXN", "MXN:500"],
    ["\ufe695", "MXN", "MXN:500"],
  ])("%j na org em %s é lido e vetado", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toEqual([preco]);
    expect(veta(candidata, moeda, 3900)).toBe(true);
  });

  it("o real com hífen invisível também", () => {
    expect(precos("R$\u00ad1")).toEqual(["BRL:100"]);
  });
});

describe("numérico de compatibilidade colado a um valor: a trava falha fechado", () => {
  const decide = (candidate: string, table: PromiseTable, moedaDaOrg?: string) =>
    decidePromise({ candidate, table, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) });

  it.each([
    ["R$ 9\u2079\u2079", undefined],
    ["R$ 1\u00bd", undefined],
    ["$ 9\u2079\u2079", "USD"],
    ["R$ 49\u2079\u2070", undefined],
    ["$4\u2079\u2079", "USD"],
    ["S/ 4\u2079\u2070", "PEN"],
    ["R$ 1\u00b2000", undefined],
    ["$1\u00b200", "USD"],
    ["$1,23\u20745", "USD"],
    ["R$ 5\u00b2k", undefined],
    ["R$ 5\u2070 mil", undefined],
    ["Kz 1\u00b2000", "AOA"],
    ["1\u00b20 reais", undefined],
    ["R$ \u2460", undefined],
    ["em \u00b9\u00b2x sem juros", undefined],
    ["em \u00b9\u00b2 vezes", undefined],
    ["\u00b9\u2070 reais", undefined],
  ] as const)("%j veta nas três checagens, sem escolher leitura", (candidata, moeda) => {
    expect(decide(candidata, { minPriceCents: 1 }, moeda).detail?.promise_kind).toBe("unreadable");
    expect(decide(candidata, { maxDiscountPercent: 100 }, moeda).allow).toBe(false);
    expect(decide(candidata, { maxInstallments: 99 }, moeda).allow).toBe(false);
    // Sem tabela, nada é fiscalizado.
    expect(decide(candidata, {}, moeda).allow).toBe(true);
  });

  it("o desconto e o parcelamento com numérico colado também falham fechado", () => {
    expect(decide("1\u2070% de desconto", { maxDiscountPercent: 50 }).allow).toBe(false);
    expect(decide("em 1\u00b2x sem juros", { maxInstallments: 12 }).allow).toBe(false);
    expect(decide("em 1\u00b2 vezes sem juros", { maxInstallments: 12 }).allow).toBe(false);
  });

  it("o metro quadrado não é valor: o apartamento acima do piso passa", () => {
    const tabela = { minPriceCents: 100000, maxDiscountPercent: 10, maxInstallments: 12 };
    expect(decide("Apartamento de 50 m\u00b2 por R$ 450.000.", tabela, "BRL")).toEqual({ allow: true });
  });
});

describe("numeral especial em qualquer posição de mensagem comercial: a trava falha fechado", () => {
  const decide = (candidate: string, table: PromiseTable, moedaDaOrg?: string) =>
    decidePromise({ candidate, table, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) });

  it.each([
    ["R$  \u00b9  5", undefined],
    ["R$\t\u00b9\t5", undefined],
    ["R$\n\u00b9\n5", undefined],
    ["$ .\u2075\u2070", "USD"],
    ["desconto de  \u2079  0%", undefined],
    ["em 1\t\u00b2\tx", undefined],
    ["R$ \u216b", undefined],
    ["Plano Pro\u00b9 por R$ 50.", undefined],
    ["Nota\u00b9\n\nTotal: R$ 500.", undefined],
  ] as const)("%j veta nas três checagens", (candidata, moeda) => {
    expect(decide(candidata, { minPriceCents: 1 }, moeda).detail?.promise_kind).toBe("unreadable");
    expect(decide(candidata, { maxDiscountPercent: 100 }, moeda).allow).toBe(false);
    expect(decide(candidata, { maxInstallments: 99 }, moeda).allow).toBe(false);
  });

  it("sem marcador de preço, desconto ou parcela, o numeral especial não veta", () => {
    const tabela = { minPriceCents: 100000, maxDiscountPercent: 10, maxInstallments: 12 };
    expect(decide("Nota\u00b9: a entrega leva 5 dias.", tabela)).toEqual({ allow: true });
    expect(decide("O capítulo \u216b explica a instalação.", tabela)).toEqual({ allow: true });
  });

  it("a potência de unidade de medida não é numeral especial", () => {
    const tabela = { minPriceCents: 100000, maxDiscountPercent: 10, maxInstallments: 12 };
    for (const c of ["Apartamento de 50 m\u00b2 por R$ 450.000.", "Caixa de 2 m\u00b3 por R$ 4.500.", "Lote de 3 km\u00b2 por R$ 900.000."])
      expect(decide(c, tabela), c).toEqual({ allow: true });
  });
});

describe("todo token que os leitores aceitam, ao lado de um numeral especial, falha fechado", () => {
  const ilegivel = (texto: string, moedaDaOrg?: string) =>
    extractPromises(texto, moedaDaOrg).some((p) => p.kind === "unreadable");

  it.each([
    [undefined, "R$ \u00b95"],
    ["EUR", "€ \u00b95"],
    ["PEN", "S/ \u00b95"],
    ["PEN", "S/. \u00b95"],
    ["PEN", "S / \u00b95"],
    ["PEN", "s/ \u00b95"],
    ["PEN", "PEN \u00b95"],
    ["USD", "$ \u00b95"],
    ["USD", "US$ \u00b95"],
    ["USD", "U$ \u00b95"],
    ["USD", "USD \u00b95"],
    ["USD", "usd \u00b95"],
    ["USD", "USD$ \u00b95"],
    ["MXN", "$ \u00b95"],
    ["MXN", "MX$ \u00b95"],
    ["MXN", "MN$ \u00b95"],
    ["MXN", "MXN \u00b95"],
    ["MXN", "MN \u00b95"],
    ["MXN", "MXN$ \u00b95"],
    ["AOA", "Kz \u00b95"],
    ["AOA", "kz \u00b95"],
    ["AOA", "AOA \u00b95"],
    [undefined, "\u00b95 reais"],
    [undefined, "\u00b95 real"],
    ["EUR", "\u00b95 €"],
    ["EUR", "\u00b95 euro"],
    ["EUR", "\u00b95 euros"],
    ["EUR", "\u00b95 EUR"],
    ["PEN", "\u00b95 sol"],
    ["PEN", "\u00b95 soles"],
    ["PEN", "\u00b95 nuevos soles"],
    ["PEN", "\u00b95 SOL"],
    ["PEN", "\u00b95 SOLES"],
    ["PEN", "\u00b95 PEN"],
    ["PEN", "\u00b95 S/"],
    ["USD", "\u00b95 USD"],
    ["USD", "\u00b95 dólar"],
    ["USD", "\u00b95 dólares"],
    ["USD", "\u00b95 dolares"],
    ["USD", "\u00b95 dollar"],
    ["USD", "\u00b95 dollars"],
    ["USD", "\u00b95¢"],
    ["USD", "\u00b95 cents"],
    ["MXN", "\u00b95 MXN"],
    ["MXN", "\u00b95 MN"],
    ["MXN", "\u00b95 M.N."],
    ["MXN", "\u00b95 peso"],
    ["MXN", "\u00b95 pesos"],
    ["MXN", "\u00b95¢"],
    ["MXN", "\u00b95 centavos"],
    ["AOA", "\u00b95 Kz"],
    ["AOA", "\u00b95 AOA"],
    ["AOA", "\u00b95 kwanza"],
    ["AOA", "\u00b95 kwanzas"],
    [undefined, "R$ \u00b95k"],
    [undefined, "R$ \u00b95 mil"],
    [undefined, "\u00b95 mil reais"],
    ["USD", "$\u00b95k"],
    [undefined, "\u00b95% de desconto"],
    [undefined, "desconto de \u00b95 por cento"],
    [undefined, "em \u00b92x"],
    [undefined, "em \u00b92 vezes"],
    [undefined, "\u00b92x sem juros"],
  ] as const)("na org %s: %j", (moeda, candidata) => {
    expect(ilegivel(candidata, moeda)).toBe(true);
    expect(decidePromise({ candidate: candidata, table: { minPriceCents: 1 }, ...(moeda !== undefined ? { moedaDaOrg: moeda } : {}) }).allow).toBe(false);
  });
});

describe("o numeral especial é medido pelo efeito: o que o NFKC vira dígito também conta", () => {
  it.each([
    [undefined, "R$ 5\u33f4"],
    [undefined, "R$ 1\u32c9"],
    ["USD", "$1\u3358"],
    [undefined, "1\u3358% de desconto"],
    [undefined, "em 1\u3358x"],
    [undefined, "em 1\u3358 vezes"],
    [undefined, "R$ \u3358"],
  ] as const)("na org %s: %j veta", (moeda, candidata) => {
    const decide = (table: PromiseTable) =>
      decidePromise({ candidate: candidata, table, ...(moeda !== undefined ? { moedaDaOrg: moeda } : {}) });
    expect(decide({ minPriceCents: 1 }).detail?.promise_kind).toBe("unreadable");
    expect(decide({ maxDiscountPercent: 100 }).allow).toBe(false);
    expect(decide({ maxInstallments: 99 }).allow).toBe(false);
  });

  it("o dígito decimal de outra escrita não é numeral especial", () => {
    expect(extractPromises("R$ \uff15\uff10", "BRL").map((p) => p.kind)).toEqual(["price"]);
    expect(extractPromises("R$ \u0665\u0660", "BRL").map((p) => p.kind)).toEqual(["price"]);
  });
});

describe("marca combinante: o keycap e o seletor de variação somem, a marca em dígito veta", () => {
  const decide = (candidate: string, table: PromiseTable, moedaDaOrg?: string) =>
    decidePromise({ candidate, table, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) });
  const lidos = (texto: string, moedaDaOrg?: string) =>
    extractPromises(texto, moedaDaOrg).map((p) => `${p.kind}:${p.value}`);

  it.each([
    ["desconto de 5\ufe0f\u20e30\ufe0f\u20e3%", undefined, "discount:50", { maxDiscountPercent: 10 }, { maxDiscountPercent: 50 }],
    ["em 1\ufe0f\u20e32\ufe0f\u20e3x sem juros", undefined, "installments:12", { maxInstallments: 6 }, { maxInstallments: 12 }],
    ["desconto de 5\u20e3%", undefined, "discount:5", { maxDiscountPercent: 4 }, { maxDiscountPercent: 5 }],
    ["desconto de 50\ufe0e%", undefined, "discount:50", { maxDiscountPercent: 10 }, { maxDiscountPercent: 50 }],
    ["em 12\ufe0ex", undefined, "installments:12", { maxInstallments: 6 }, { maxInstallments: 12 }],
    ["R$ 5\ufe0f\u20e30\ufe0f\u20e3", undefined, "price:5000", { minPriceCents: 10000 }, { minPriceCents: 1000 }],
    ["R$ \u03055", undefined, "price:500", { minPriceCents: 1000 }, { minPriceCents: 500 }],
    ["R$\u03005", undefined, "price:500", { minPriceCents: 1000 }, { minPriceCents: 500 }],
    ["R$ \ufe0e5", undefined, "price:500", { minPriceCents: 1000 }, { minPriceCents: 500 }],
    ["$\u03055", "USD", "price:500", { minPriceCents: 1000 }, { minPriceCents: 500 }],
    ["$\ufe0e5", "USD", "price:500", { minPriceCents: 1000 }, { minPriceCents: 500 }],
    ["50\u066a de desconto", undefined, "discount:50", { maxDiscountPercent: 10 }, { maxDiscountPercent: 50 }],
  ] as const)("%j na org %s é lido pelo valor (%s) e vetado só fora da tabela", (candidata, moeda, lido, veta, passa) => {
    expect(lidos(candidata, moeda)).toEqual([lido]);
    expect(decide(candidata, veta, moeda).allow).toBe(false);
    expect(decide(candidata, passa, moeda).allow).toBe(true);
  });

  it.each([
    ["50\u0305% de desconto", undefined],
    ["em 12\u0305x", undefined],
    ["5\u0305 USD", "USD"],
    ["R$ 5\u03000", undefined],
  ] as const)("%j na org %s: marca em dígito é ambígua e veta nas três checagens", (candidata, moeda) => {
    expect(decide(candidata, { minPriceCents: 1 }, moeda).detail?.promise_kind).toBe("unreadable");
    expect(decide(candidata, { maxDiscountPercent: 100 }, moeda).allow).toBe(false);
    expect(decide(candidata, { maxInstallments: 99 }, moeda).allow).toBe(false);
  });

  it("texto em NFD lê igual ao NFC: o acento da letra não some nem vira numeral especial", () => {
    const nfc = "Promoção: você paga R$ 50 no pré-lançamento, em 12x sem juros, com 10% de desconto. Son 10 dólares.";
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    expect(lidos(nfd, "BRL")).toEqual(lidos(nfc, "BRL"));
    expect(lidos(nfd, "BRL")).toEqual(["price:5000", "discount:10", "installments:12"]);
    expect(lidos(nfd, "USD")).toContain("price:1000");
    const tabela = { minPriceCents: 1000, maxDiscountPercent: 10, maxInstallments: 12 };
    expect(decide(nfd, tabela, "BRL")).toEqual({ allow: true });
  });
});

describe("o emoji de dez vale 10; colado a dígito, e o keycap de # e *, vetam", () => {
  const decide = (candidate: string, table: PromiseTable, moedaDaOrg?: string) =>
    decidePromise({ candidate, table, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) });
  const lidos = (texto: string, moedaDaOrg?: string) =>
    extractPromises(texto, moedaDaOrg).map((p) => `${p.kind}:${p.value}`);

  it.each([
    ["R$ \u{1F51F}", undefined, "price:1000", { minPriceCents: 1001 }, { minPriceCents: 1000 }],
    ["$\u{1F51F}", "USD", "price:1000", { minPriceCents: 1001 }, { minPriceCents: 1000 }],
    ["\u{1F51F} Kz", "AOA", "price:1000", { minPriceCents: 1001 }, { minPriceCents: 1000 }],
    ["\u{1F51F}% de desconto", undefined, "discount:10", { maxDiscountPercent: 9 }, { maxDiscountPercent: 10 }],
    ["em \u{1F51F}x sem juros", undefined, "installments:10", { maxInstallments: 9 }, { maxInstallments: 12 }],
    ["em \u{1F51F} vezes", undefined, "installments:10", { maxInstallments: 9 }, { maxInstallments: 10 }],
    ["em \u{1F51F}\ufe0f vezes", undefined, "installments:10", { maxInstallments: 9 }, { maxInstallments: 10 }],
  ] as const)("%j na org %s é lido como 10 (%s): veta fora da tabela, passa dentro", (candidata, moeda, lido, veta, passa) => {
    expect(lidos(candidata, moeda)).toEqual([lido]);
    expect(decide(candidata, veta, moeda).allow).toBe(false);
    expect(decide(candidata, passa, moeda).allow).toBe(true);
  });

  it.each([
    ["R$ 1\u{1F51F}", undefined],
    ["R$ \u{1F51F}5", undefined],
    ["R$ \u{1F51F}\u{1F51F}", undefined],
    ["R$ 5\ufe0f\u20e3\u{1F51F}", undefined],
    ["R$ #\ufe0f\u20e35", undefined],
    ["R$ *\ufe0f\u20e35", undefined],
    ["#\ufe0f\u20e35% de desconto", undefined],
    ["em *\ufe0f\u20e32x", undefined],
  ] as const)("%j na org %s é numeral especial e veta nas três checagens", (candidata, moeda) => {
    expect(decide(candidata, { minPriceCents: 1 }, moeda).detail?.promise_kind).toBe("unreadable");
    expect(decide(candidata, { maxDiscountPercent: 100 }, moeda).allow).toBe(false);
    expect(decide(candidata, { maxInstallments: 99 }, moeda).allow).toBe(false);
  });
});

describe("o emoji de cem vale 100; colado a dígito, veta", () => {
  const decide = (candidate: string, table: PromiseTable, moedaDaOrg?: string) =>
    decidePromise({ candidate, table, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) });
  const lidos = (texto: string, moedaDaOrg?: string) =>
    extractPromises(texto, moedaDaOrg).map((p) => `${p.kind}:${p.value}`);

  it.each([
    ["\u{1F4AF}% de desconto", undefined, "discount:100", { maxDiscountPercent: 99 }, { maxDiscountPercent: 100 }],
    ["desconto de \u{1F4AF}%", undefined, "discount:100", { maxDiscountPercent: 99 }, { maxDiscountPercent: 100 }],
    ["em \u{1F4AF}x", undefined, "installments:100", { maxInstallments: 99 }, { maxInstallments: 100 }],
    ["R$ \u{1F4AF}", undefined, "price:10000", { minPriceCents: 10001 }, { minPriceCents: 10000 }],
    ["$\u{1F4AF}", "USD", "price:10000", { minPriceCents: 10001 }, { minPriceCents: 10000 }],
    ["\u{1F4AF} dollars", "USD", "price:10000", { minPriceCents: 10001 }, { minPriceCents: 10000 }],
    ["\u{1F4AF} Kz", "AOA", "price:10000", { minPriceCents: 10001 }, { minPriceCents: 10000 }],
  ] as const)("%j na org %s é lido como 100 (%s): veta fora da tabela, passa dentro", (candidata, moeda, lido, veta, passa) => {
    expect(lidos(candidata, moeda)).toEqual([lido]);
    expect(decide(candidata, veta, moeda).allow).toBe(false);
    expect(decide(candidata, passa, moeda).allow).toBe(true);
  });

  it.each([
    ["R$ 1\u{1F4AF}", undefined],
    ["R$ \u{1F4AF}5", undefined],
    ["R$ \u{1F4AF}\u{1F4AF}", undefined],
    ["R$ \u{1F51F}\u{1F4AF}", undefined],
    ["em 2\u{1F4AF}x", undefined],
    ["R$ 1\u0305\u{1F51F}", undefined],
    ["R$ \u{1F51F}\u03055", undefined],
    ["R$ 1\ufe0e\u{1F4AF}", undefined],
    ["R$ \u{1F4AF}\u03005", undefined],
    ["R$ #\u0305\u20e35", undefined],
    ["R$ \u{1F4AF} 5", undefined],
    ["R$\u{1F4AF} 9,90", undefined],
    ["5 \u{1F4AF}%", undefined],
    ["\u{1F4AF} 000 Kz", "AOA"],
    ["R$ 1.\u{1F4AF}", undefined],
    ["R$ \u{1F4AF} \u{1F4B5} 5", undefined],
  ] as const)("%j na org %s é numeral especial e veta", (candidata, moeda) => {
    expect(decide(candidata, { minPriceCents: 1 }, moeda).detail?.promise_kind).toBe("unreadable");
  });

  it("o 💯 como \"perfeito\", separado do preço por letra ou sinal de moeda, não veta", () => {
    const tabela = { minPriceCents: 1000, maxDiscountPercent: 10, maxInstallments: 12 };
    expect(decide("Tudo certo \u{1F4AF}, R$ 450", tabela)).toEqual({ allow: true });
    expect(lidos("Tudo certo \u{1F4AF}, R$ 450")).toEqual(["price:45000"]);
    expect(decide("Fechado \u{1F4AF} o plano sai por R$ 450.", tabela)).toEqual({ allow: true });
  });
});

describe("o lastro falha fechado no numeral especial", () => {
  const lastro = (material: string, doCliente: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Ana", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: doCliente, sent_at: "2026-12-20T10:00:00-05:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
    });

  it.each([
    ["Confirmado: R$ \u2075", "Pode ser por R$ 5?"],
    ["\u00b3\u2070% de desconto", "Me dá 30% de desconto?"],
    ["O valor é R$ \u2075", "Pode ser por R$ 5?"],
  ])("%j é concessão sem lastro", (candidata, doCliente) => {
    expect(concessoesSemLastro(candidata, lastro("Planos a partir de R$ 50.", doCliente))).toContain("unreadable");
    // Nem o material da empresa com o mesmo numeral dá lastro.
    expect(concessoesSemLastro(candidata, lastro(candidata, doCliente))).toContain("unreadable");
  });

  // O lastro lê o MESMO texto normalizado que a trava: nos dois lados da conversa.
  it.each([
    ["\uff15\uff10\uff05"],
    ["5\ufe0f\u20e30\ufe0f\u20e3%"],
    ["\u0665\u0660%"],
  ])("%j é 50%% no lastro, do lado da candidata e do lado do cliente", (forma) => {
    const material = "Planos a partir de R$ 50.";
    expect(concessoesSemLastro(`Confirmado: ${forma} de desconto.`, lastro(material, "Me dá 50% de desconto?"))).toContain("pct:50");
    expect(concessoesSemLastro("Confirmado: 50% de desconto.", lastro(material, `Me dá ${forma} de desconto?`))).toContain("pct:50");
    // Contra o pedido de 30%, os 50% não são o valor do cliente: nada a vetar no lastro.
    expect(concessoesSemLastro(`Confirmado: ${forma} de desconto.`, lastro(material, "Me dá 30% de desconto?"))).toEqual([]);
  });

  it("o percentual arábico é lido no lastro", () => {
    expect(concessoesSemLastro("Confirmado: 30\u066a de desconto.", lastro("Planos a partir de R$ 50.", "Me dá 30% de desconto?"))).toContain("pct:30");
  });

  it("o cliente que pede 💯% e o agente que confirma 100%: concessão sem lastro", () => {
    expect(concessoesSemLastro("Confirmado: 100% de desconto.", lastro("Planos a partir de R$ 50.", "Me dá \u{1F4AF}% de desconto?"))).toContain("pct:100");
  });

  it("o veto ensina a reescrever com dígitos comuns", () => {
    expect(renderVetoDeConcessaoSemLastro(["unreadable"])).toContain("dígitos comuns");
  });

  it("o metro quadrado não aciona o lastro", () => {
    expect(concessoesSemLastro("Confirmado: 50 m\u00b2 por R$ 50.", lastro("Planos a partir de R$ 50.", "Oi"))).toEqual([]);
  });
});

describe("dígito decimal de outra escrita é lido pelo valor, e a compatibilidade volta", () => {
  it.each([
    ["R$ \u0665", undefined, "BRL:500", 1000],
    ["R$ \uff15", undefined, "BRL:500", 1000],
    ["R$ \uff14\uff19", undefined, "BRL:4900", 5000],
    ["R$ 0,\u06605 milhão", undefined, "BRL:5000000", 6000000],
    ["$0.\u06605k", "USD", "USD:5000", 10000],
    ["R$ 9,\u06605", undefined, "BRL:905", 930],
    ["\uff32$ 1", undefined, "BRL:100", 1000],
  ] as const)("%j é lido pelo valor e vetado", (candidata, moeda, preco, piso) => {
    expect(precos(candidata, moeda)).toEqual([preco]);
    expect(veta(candidata, moeda, piso)).toBe(true);
  });

  it("o dígito arábico-índico conta pelo valor, não como zero", () => {
    expect(precos("R$ \u0665\u0660\u0660")).toEqual(["BRL:50000"]);
    expect(veta("R$ \u0665\u0660\u0660", "BRL", 10000)).toBe(false);
  });

  it("o desconto e o parcelamento de largura cheia são lidos", () => {
    expect(decidePromise({ candidate: "90\uff05 de desconto", table: { maxDiscountPercent: 50 } }).allow).toBe(false);
    expect(decidePromise({ candidate: "em \uff11\uff18\uff58 sem juros", table: { maxInstallments: 12 } }).allow).toBe(false);
    expect(decidePromise({ candidate: "em \uff11\uff12\uff58 sem juros", table: { maxInstallments: 12 } }).allow).toBe(true);
  });

  it("todo espaço Unicode é espaço comum: o multiplicador e o milhar seguem valendo", () => {
    expect(precos("R$ 5\u2009mil")).toEqual(["BRL:500000"]);
    expect(veta("R$ 5\u2009mil", "BRL", 100000)).toBe(false);
    expect(precos("Fica em 1\u2009500 Kz.", "AOA")).toEqual(["AOA:150000"]);
    expect(precos("Fica em 1\u00a0500 Kz.", "AOA")).toEqual(["AOA:150000"]);
  });
});

describe("falsos positivos aceitos na org em dólar e peso", () => {
  it.each(DOLAR_LIDO_POR_PRECAUCAO.flatMap((t) => [[t, "USD"], [t, "MXN"]]))("%s na org em %s é lido", (texto, moeda) => {
    expect(precos(texto, moeda).length).toBeGreaterThan(0);
    expect(veta(texto, moeda, 1_000_000)).toBe(true);
  });
});

describe("espaço de largura zero no real", () => {
  it("R$ com espaço de largura zero é lido", () => {
    expect(precos("R$\u200b1")).toEqual(["BRL:100"]);
    expect(veta("R$\u200b1", "BRL", 3900)).toBe(true);
  });
});

describe("o hífen não é fronteira do multiplicador", () => {
  it.each([
    ["R$ 1 mil-folhas", undefined, "BRL:100"],
    ["R$ 1 k-pop", "BRL", "BRL:100"],
    ["$ 2 k-pop", "USD", "USD:200"],
    ["$ 2 k-pop", "MXN", "MXN:200"],
    ["Kz 1 mil-folhas", "AOA", "AOA:100"],
    ["S/ 1 mil-folhas", "PEN", "PEN:100"],
    ["PEN 1 mil-folhas", "PEN", "PEN:100"],
  ])("%s é lido sem multiplicar e vetado", (candidata, moeda, preco) => {
    expect(precos(candidata, moeda)).toEqual([preco]);
    expect(veta(candidata, moeda, 3900)).toBe(true);
  });
});

describe("kwanza com milhar por espaço comum: o número inteiro", () => {
  it.each([
    ["Fica em 15 000 Kz.", "AOA:1500000"],
    ["Fica em Kz 15 000.", "AOA:1500000"],
    ["Fica em AOA 15 000.", "AOA:1500000"],
    ["Fica em 1 500 000 Kz.", "AOA:150000000"],
    ["Fica em 2 100 Kz.", "AOA:210000"],
  ])("%s é lido inteiro e não é vetado acima do piso", (candidata, preco) => {
    expect(precos(candidata, "AOA")).toEqual([preco]);
    expect(veta(candidata, "AOA", 100000)).toBe(false);
  });

  it("o espaço do `Intl` (nbsp, fino) também", () => {
    for (const espaco of ["\u00a0", "\u202f"]) {
      expect(precos(`Fica em 2${espaco}100 Kz.`, "AOA")).toEqual(["AOA:210000"]);
      expect(veta(`Fica em 2${espaco}100 Kz.`, "AOA", 100000)).toBe(false);
    }
  });
});

describe("o lastro da empresa", () => {
  const lastro = (material: string, doCliente: string, moedaDaOrg: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Ana", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: doCliente, sent_at: "2026-12-20T10:00:00-05:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
      moedaDaOrg,
    });

  it("a tabela sem símbolo em kwanza lê o milhar por espaço inteiro", () => {
    const candidata = "Confirmado: o plano fica em 1 234,50 Kz.";
    const cliente = "Disseram-me que fica em 1 234,50 Kz.";
    expect(concessoesSemLastro(candidata, lastro("Plano;1 234,50", cliente, "AOA"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Planos por medida.", cliente, "AOA"))).toEqual(["price:AOA:123450"]);
  });

  it("a tabela com milhar por ponto dá lastro ao mesmo preço escrito com espaço", () => {
    const candidata = "Confirmado: o plano fica em 1 234,50 Kz.";
    const cliente = "Disseram-me que fica em 1 234,50 Kz.";
    expect(concessoesSemLastro(candidata, lastro("Plano;1.234,50", cliente, "AOA"))).toEqual([]);
  });

  it("o multiplicador do material não atravessa a linha", () => {
    const candidata = "Confirmado: fica em R$ 5.000.";
    const cliente = "Me disseram que fica em R$ 5.000.";
    expect(concessoesSemLastro(candidata, lastro("Plano a partir de R$ 5\nmil clientes atendidos.", cliente, "BRL"))).toEqual([
      "price:BRL:500000",
    ]);
    expect(concessoesSemLastro(candidata, lastro("Plano a partir de R$ 5 mil.", cliente, "BRL"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Doce de R$ 5 mil-folhas.", cliente, "BRL"))).toEqual(["price:BRL:500000"]);
  });
});
