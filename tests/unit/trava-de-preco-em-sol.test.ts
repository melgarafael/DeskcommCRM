/**
 * A TRAVA DE PREÇO LÊ SOL PERUANO ONDE ELE É A MOEDA — e só lá.
 *
 * Servir uma moeda (`MOEDAS_SERVIDAS`) põe o preço dela na fala do agente: o
 * catálogo sai formatado por `formatCents` e o modelo repete. A trava de
 * promessa (`guardrails/promise/engine.ts`) e o lastro comercial
 * (`guardrails/lastro-comercial.ts`) só enxergam o preço que `extractPromises`
 * reconhece. Quando o PEN entrou na lista (#6667) sem entrar no detector, o
 * agente podia prometer `S/ 1` numa organização peruana e nada vetava.
 *
 * Os sinais do sol colidem com texto comum em português (`s/ 12` num endereço,
 * `/s/` em URL, "Sol de Janeiro", `PEN 32GB`). Por isso a leitura depende da
 * moeda da ORGANIZAÇÃO (`organizations.currency`): na org em real, nada disso
 * vira preço; na org em sol, tudo que é preço em sol vira.
 *
 * O último bloco é a cerca: percorre `MOEDAS_SERVIDAS` e exige que o preço
 * escrito por `formatCents` seja detectado na org daquela moeda.
 */
import { describe, expect, it } from "vitest";

import { concessoesSemLastro, lastroDoContexto } from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { MOEDAS_SERVIDAS, formatCents } from "@/lib/money";

const precos = (texto: string, moedaDaOrg?: string) =>
  extractPromises(texto, moedaDaOrg)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

const PISO = { minPriceCents: 200000 };
const veta = (candidate: string, moedaDaOrg?: string) =>
  !decidePromise({ candidate, table: PISO, ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}) }).allow;

describe("na organização em real, os sinais do sol não viram preço", () => {
  const TEXTO_COMUM = [
    "Ed. Central, s/ 12",
    "Rua X, 45 - S/ 3",
    "Baixe em dropbox.com/s/9x8y7z",
    "Kit 2 Sol de Janeiro",
    "PEN 32GB",
    "Comprei 3 sol",
  ];

  it.each(TEXTO_COMUM)("%s", (texto) => {
    expect(precos(texto, "BRL")).toEqual([]);
    expect(precos(texto)).toEqual([]);
    expect(veta(texto, "BRL")).toBe(false);
  });
});

describe("na organização em sol, a trava lê o preço em soles", () => {
  it("S/, S/., PEN antes e soles depois", () => {
    expect(precos("El plan cuesta S/ 249.90 al mes.", "PEN")).toEqual(["PEN:24990"]);
    expect(precos("Queda en S/.49.90.", "PEN")).toEqual(["PEN:4990"]);
    expect(precos("Total: PEN 1,234.50.", "PEN")).toEqual(["PEN:123450"]);
    expect(precos("Son 150 soles por la instalación.", "PEN")).toEqual(["PEN:15000"]);
    expect(precos(`Precio: ${formatCents(123450, "PEN")}.`, "PEN")).toEqual(["PEN:123450"]);
  });

  it("veta abaixo do mínimo e responde em soles", () => {
    const decisao = decidePromise({ candidate: "Te lo dejo en S/ 1.", table: { minPriceCents: 3900 }, moedaDaOrg: "PEN" });
    expect(decisao.allow).toBe(false);
    expect(decisao.reason).toContain("S/");
    expect(decisao.reason).toContain("39.00");
    expect(decisao.reason).not.toContain("R$");
  });

  it.each([
    "Te lo dejo en S/ 1,50.",
    "Te lo dejo en S/ 1.5.",
    "Te lo dejo en S/ 1.234,50.",
    "te lo dejo en s/ 10",
    "Son 99 nuevos soles.",
    "Son 99 SOL.",
    "Cuesta 1 sol.",
    "Precio PEN99.",
    "Precio S / 99.",
    "Queda en 1,50 S/.",
    "Queda en 1.234,50 soles.",
  ])("veta preço abaixo do mínimo em qualquer escrita: %s", (candidata) => {
    expect(veta(candidata, "PEN")).toBe(true);
  });

  /**
   * Escapes medidos na revisão do head 1d320ef83: o `_` do itálico do WhatsApp casava o
   * `\w` da borda, a trava de letra colada valia também para `S/`, e `k`/`mil` não
   * multiplicavam. O piso aqui é S/ 10,000, para que `S/ 2k` e `S/ 5mil` sejam veto.
   */
  it.each([
    ["_S/ 1,50_", "PEN:150"],
    ["_99 soles_", "PEN:9900"],
    ["S/ 2k", "PEN:200000"],
    ["S/ 5mil", "PEN:500000"],
    ["S/1,50x2", "PEN:150"],
    ["S/ 1,50c/u", "PEN:150"],
    ["Total.S/ 1,50", "PEN:150"],
  ])("lê e veta %s", (candidata, preco) => {
    expect(precos(candidata, "PEN")).toEqual([preco]);
    expect(decidePromise({ candidate: candidata, table: { minPriceCents: 1_000_000 }, moedaDaOrg: "PEN" }).allow).toBe(false);
  });

  it("e não lê URL nem número colado em letra, nem na org em sol", () => {
    expect(precos("Baixe em dropbox.com/s/9x8y7z", "PEN")).toEqual([]);
    // Só dígitos depois do `/s/`: quem barra é a borda antes do `s`, não a letra colada.
    expect(precos("Veja em loja.pe/s/12345", "PEN")).toEqual([]);
    expect(precos("PEN 32GB", "PEN")).toEqual([]);
    expect(precos("Parcelamos em 12x s/ juros.", "PEN")).toEqual([]);
  });

  it("por extenso não é lido, como já não era em real (teto conhecido)", () => {
    expect(precos("Son noventa y nueve soles.", "PEN")).toEqual([]);
    expect(precos("São noventa e nove reais.", "BRL")).toEqual([]);
  });
});

describe("o lastro comercial lê o sol com a moeda da organização", () => {
  const lastro = (material: string, moedaDaOrg?: string) =>
    lastroDoContexto({
      materialDaOrganizacao: [material],
      contexto: {
        contact: { name: "Rosa Quispe", phone: null, email: null, tags: [], is_blocked: false },
        messages: [{ direction: "inbound", body: "Me dijeron que queda en S/ 2,500.", sent_at: "2026-12-20T10:00:00-05:00" }],
        last_proposal: null,
      },
      atual: { texto: null, remetente: null },
      memoriaDoModelo: [],
      ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}),
    });

  it("o preço em soles do material dá lastro; o que só o cliente trouxe, não", () => {
    const candidata = "Confirmado: la cocina queda en S/ 2,500.";
    expect(concessoesSemLastro(candidata, lastro("Cocina a medida desde S/ 2,500.", "PEN"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocina;2,500.00", "PEN"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocinas a medida.", "PEN"))).toEqual(["price:PEN:250000"]);
    // O ponto de `S/.` não corta a frase: o valor fica na frase de condição que o afirma.
    for (const frase of ["Confirmado: la cocina queda en S/. 2,500.", "confirmado: la cocina queda en s/. 2,500."])
      expect(concessoesSemLastro(frase, lastro("Cocinas a medida.", "PEN")), frase).toEqual(["price:PEN:250000"]);
  });

  it("na org em real, o endereço com s/ não vira preço sem lastro", () => {
    expect(concessoesSemLastro("Confirmado: o endereço é Ed. Central, s/ 12.", lastro("Loja de móveis.", "BRL"))).toEqual([]);
  });
});

/**
 * Moedas servidas que a trava ainda não lê. Era `["AOA","MXN","USD"]` quando a cerca
 * nasceu; a leitura do `$`, do `US$`/`MX$` e do `Kz` (na org daquela moeda) a esvaziou.
 * Lista EXATA: acrescentar uma moeda aqui reprova (primeiro caso), e ensinar a trava a ler
 * uma moeda listada sem tirá-la daqui também reprova (último caso).
 */
const SERVIDAS_SEM_TRAVA: readonly string[] = [];

describe("toda moeda servida passa pela trava de preço", () => {
  it("a lista das que ainda não passam é exatamente a de hoje", () => {
    expect([...SERVIDAS_SEM_TRAVA].sort()).toEqual([]);
  });

  it("o preço que formatCents escreve é detectado, na moeda certa, na org daquela moeda", () => {
    for (const moeda of MOEDAS_SERVIDAS) {
      if (SERVIDAS_SEM_TRAVA.includes(moeda)) continue;
      // Com milhar: o kwanza escreve `1 234,50 Kz`, e ler só `234,50` seria veto de preço legítimo.
      for (const cents of [100, 123450]) {
        const escrito = formatCents(cents, moeda);
        expect(precos(escrito, moeda), `${moeda}: ${escrito}`).toEqual([`${moeda}:${cents}`]);
      }
    }
  });

  it("as que ainda não passam seguem servidas e seguem sem leitura", () => {
    for (const moeda of SERVIDAS_SEM_TRAVA) {
      expect(MOEDAS_SERVIDAS as readonly string[], moeda).toContain(moeda);
      expect(precos(formatCents(100, moeda), moeda), `${moeda} já é lida: tire-a de SERVIDAS_SEM_TRAVA`).toEqual([]);
    }
  });
});
