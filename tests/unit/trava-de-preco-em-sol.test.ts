/**
 * A TRAVA DE PREÇO LÊ SOL PERUANO — e toda moeda servida passa por ela.
 *
 * Servir uma moeda (`MOEDAS_SERVIDAS`) põe o preço dela na boca do agente: o
 * catálogo sai formatado por `formatCents` e o modelo repete. A trava de
 * promessa (`guardrails/promise/engine.ts`) e o lastro comercial
 * (`guardrails/lastro-comercial.ts`) só enxergam o preço que `extractPromises`
 * reconhece. Quando o PEN entrou na lista (#6667) sem entrar no detector, o
 * agente podia prometer `S/ 1` numa organização peruana e nada vetava.
 *
 * O último bloco é a cerca: percorre `MOEDAS_SERVIDAS` e exige que o preço
 * escrito por `formatCents` seja detectado. Uma moeda nova não entra na lista
 * sem entrar na trava.
 */
import { describe, expect, it } from "vitest";

import { concessoesSemLastro, lastroDoContexto } from "@/lib/agent-engine/guardrails/lastro-comercial";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { MOEDAS_SERVIDAS, formatCents } from "@/lib/money";

const precos = (texto: string) =>
  extractPromises(texto)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

describe("a trava reconhece preço em soles, na convenção do Peru", () => {
  it("S/, S/., PEN antes e soles depois", () => {
    expect(precos("El plan cuesta S/ 249.90 al mes.")).toEqual(["PEN:24990"]);
    expect(precos("Queda en S/. 49.90.")).toEqual(["PEN:4990"]);
    expect(precos("Queda en S/.49.90.")).toEqual(["PEN:4990"]);
    expect(precos("Total: PEN 1,234.50.")).toEqual(["PEN:123450"]);
    expect(precos("Son 150 soles por la instalación.")).toEqual(["PEN:15000"]);
    expect(precos("Cuesta 1 sol por envío.")).toEqual(["PEN:100"]);
    expect(precos(`Precio: ${formatCents(123450, "PEN")}.`)).toEqual(["PEN:123450"]);
  });

  it("não lê número pela metade nem o que não é moeda", () => {
    // Sem prefixo, só a convenção es-PE estrita: `1.234,50 soles` não vira `234,50`.
    expect(precos("Son 1.234,50 soles.")).toEqual([]);
    // `s/` sem número é "sem" em pt-BR, e `pen` minúsculo é pen drive.
    expect(precos("Parcelamos em 12x s/ juros.")).toEqual([]);
    expect(precos("Temos 16 pen drives no estoque.")).toEqual([]);
    expect(precos("Temos 500 clientes.")).toEqual([]);
  });

  it("depois de S/ ou PEN, lê o número inteiro em qualquer convenção", () => {
    expect(precos("Queda en S/ 1,50.")).toEqual(["PEN:150"]);
    expect(precos("Queda en S/ 1.5.")).toEqual(["PEN:150"]);
    expect(precos("Queda en S/ 1.234,50.")).toEqual(["PEN:123450"]);
    expect(precos("queda en s/ 10")).toEqual(["PEN:1000"]);
  });

  it("e veta o preço abaixo do mínimo escrito fora da convenção do Peru", () => {
    const candidatas = ["Te lo dejo en S/ 1,50.", "Te lo dejo en S/ 1.5.", "Te lo dejo en S/ 1.234,50.", "te lo dejo en s/ 10"];
    for (const candidate of candidatas)
      expect(decidePromise({ candidate, table: { minPriceCents: 200000 } }).allow, candidate).toBe(false);
  });

  it("veta abaixo do mínimo e responde em soles", () => {
    const decisao = decidePromise({ candidate: "Te lo dejo en S/ 1.", table: { minPriceCents: 3900 } });
    expect(decisao.allow).toBe(false);
    expect(decisao.reason).toContain("S/");
    expect(decisao.reason).toContain("39.00");
    expect(decisao.reason).not.toContain("R$");
  });

  it("o preço em soles do material da empresa dá lastro; o que só o cliente trouxe, não", () => {
    const lastro = (material: string) =>
      lastroDoContexto({
        materialDaOrganizacao: [material],
        contexto: {
          contact: { name: "Rosa Quispe", phone: null, email: null, tags: [], is_blocked: false },
          messages: [{ direction: "inbound", body: "Me dijeron que queda en S/ 2,500.", sent_at: "2026-12-20T10:00:00-05:00" }],
          last_proposal: null,
        },
        atual: { texto: null, remetente: null },
        memoriaDoModelo: [],
      });
    const candidata = "Confirmado: la cocina queda en S/ 2,500.";
    expect(concessoesSemLastro(candidata, lastro("Cocina a medida desde S/ 2,500."))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocina;2,500.00"))).toEqual([]);
    expect(concessoesSemLastro(candidata, lastro("Cocinas a medida."))).toEqual(["price:PEN:250000"]);
    // O ponto de `S/.` não corta a frase: o valor fica na frase de condição que o afirma.
    for (const frase of ["Confirmado: la cocina queda en S/. 2,500.", "confirmado: la cocina queda en s/. 2,500."])
      expect(concessoesSemLastro(frase, lastro("Cocinas a medida.")), frase).toEqual(["price:PEN:250000"]);
  });
});

/**
 * Moedas servidas ANTES desta cerca que a trava ainda não lê: o `$` do dólar e
 * do peso mexicano e o `Kz` do kwanza. Lista que SÓ ENCOLHE — o segundo caso
 * reprova quando alguém ensinar a trava a ler uma delas e esquecer de tirá-la
 * daqui, e o primeiro reprova toda moeda nova que entrar sem a trava.
 */
const SERVIDAS_SEM_TRAVA = ["AOA", "MXN", "USD"];

describe("toda moeda servida passa pela trava de preço", () => {
  it("o preço que formatCents escreve é detectado, na moeda certa", () => {
    for (const moeda of MOEDAS_SERVIDAS) {
      if (SERVIDAS_SEM_TRAVA.includes(moeda)) continue;
      const escrito = formatCents(100, moeda);
      expect(precos(escrito), `${moeda}: ${escrito}`).toEqual([`${moeda}:100`]);
    }
  });

  it("a lista das que ainda não passam só encolhe", () => {
    for (const moeda of SERVIDAS_SEM_TRAVA) {
      expect(MOEDAS_SERVIDAS as readonly string[], moeda).toContain(moeda);
      expect(precos(formatCents(100, moeda)), `${moeda} já é lida: tire-a de SERVIDAS_SEM_TRAVA`).toEqual([]);
    }
  });
});
