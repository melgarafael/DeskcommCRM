/**
 * A guarda de ordem da contagem do Inbox, nos DOIS sentidos (#4325, follow-up).
 *
 * O parecer da triagem no #6147: a guarda só protegia um sentido, porque a
 * contagem LEVE nunca entrava em `APLICADAS` — uma completa atrasada passava por
 * cima do número que o crachá acabou de trazer. Estes casos fixam o contrato:
 *
 *  - leve nova, completa velha chegando depois → o número do crachá é o que fica;
 *  - completa nova, leve velha chegando depois → a leve devolve o aplicado;
 *  - a leve que ESPERA a completa não ganha sequência (não é pedido novo);
 *  - completo × completo do mesmo recorte com URLs diferentes também respeita.
 *
 * O `recorte` é sempre único por caso: o módulo guarda estado entre chamadas
 * (`APLICADAS`), e recorte repetido faria um caso ler o número do outro.
 */
import { describe, expect, it } from "vitest";

import { pedirContagemCompleta, pedirContagemDaFila } from "@/hooks/inbox/useConversationCounts";

type Diferido<T> = { promessa: Promise<T>; resolver: (v: T) => void };

function diferir<T>(): Diferido<T> {
  let resolver!: (v: T) => void;
  const promessa = new Promise<T>((ok) => {
    resolver = ok;
  });
  return { promessa, resolver };
}

/** Só os campos que estes casos leem; a rota devolve mais, e não vem ao caso. */
const completa = (fila: number) => ({ fila, unassigned: fila, mine: 0, all: fila, open: fila });

describe("guarda de ordem das contagens", () => {
  it("leve mais nova: a completa que chega atrasada NÃO volta no tempo", async () => {
    const recorte = "org-a|guardas-1";
    const velha = diferir<ReturnType<typeof completa>>();

    const daCompleta = pedirContagemCompleta(recorte, "/contagens?todas", () => velha.promessa);
    // O crachá busca sozinho (não há completa em voo para a URL dele) e chega antes.
    expect(await pedirContagemDaFila(recorte, "/contagens?fila", "/contagens?outra", async () => ({ fila: 3, unassigned: 3 })))
      .toEqual({ fila: 3, unassigned: 3 });

    velha.resolver(completa(5));
    const dados = await daCompleta;
    expect(dados.fila, "a resposta velha do crachá sobrescreveu o número novo").toBe(3);
    expect(dados.unassigned).toBe(3);
  });

  it("completa mais nova: a leve atrasada devolve o que já está aplicado", async () => {
    const recorte = "org-a|guardas-2";
    const leve = diferir<{ fila: number; unassigned: number }>();

    const daLeve = pedirContagemDaFila(recorte, "/contagens?fila", "/contagens?sem-completa", () => leve.promessa);
    await pedirContagemCompleta(recorte, "/contagens?todas", async () => completa(7));

    leve.resolver({ fila: 5, unassigned: 5 });
    expect(await daLeve).toEqual({ fila: 7, unassigned: 7 });
  });

  it("a leve que ESPERA a completa não passa à frente dela", async () => {
    const recorte = "org-a|guardas-3";
    const completaEmVoo = diferir<ReturnType<typeof completa>>();

    const daCompleta = pedirContagemCompleta(recorte, "/contagens?todas", () => completaEmVoo.promessa);
    const daLeve = pedirContagemDaFila(recorte, "/contagens?fila", "/contagens?todas", async () => {
      throw new Error("a leve não devia buscar: a completa do mesmo recorte já está na estrada");
    });
    completaEmVoo.resolver(completa(4));

    expect(await daLeve).toEqual({ fila: 4, unassigned: 4 });
    expect((await daCompleta).fila).toBe(4);
  });

  it("duas completas do mesmo recorte com URLs diferentes: a velha não volta no tempo", async () => {
    const recorte = "org-a|guardas-4";
    const velha = diferir<ReturnType<typeof completa>>();

    const daVelha = pedirContagemCompleta(recorte, "/contagens?aba=minhas", () => velha.promessa);
    await pedirContagemCompleta(recorte, "/contagens?aba=todas", async () => completa(2));

    velha.resolver(completa(9));
    const dados = await daVelha;
    expect(dados.fila, "a aba antiga trouxe o número do passado").toBe(2);
    // As outras abas desta resposta são novas e continuam valendo.
    expect(dados.all).toBe(9);
  });
});
