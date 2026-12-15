/**
 * A roleta grava o corretor no lead e o log que o ranking lê: depois do commit
 * de qualquer ação dela, o cache do painel daquela organização sai. A
 * transação é um dublê (o SQL da roleta roda nas invariantes de banco); o que
 * se prova aqui é a ligação: sucesso invalida, falha não, outra organização
 * fica como estava.
 */
import type pg from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ConfigServidor from "./config-servidor";

const transacao = vi.hoisted(() => ({ falhar: false }));

vi.mock("./config-servidor", async (original) => ({
  ...(await original<typeof ConfigServidor>()),
  emTransacao: async () => {
    if (transacao.falhar) throw new Error("rollback");
    return { id: "fila" };
  },
}));

import { lembrar, zerarCacheDoPainel } from "./cache";
import { executarAcaoDaRoleta, zerarCicloDaFila } from "./roleta-servidor";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const pool = {} as pg.Pool;
const AGORA = new Date("2026-12-15T15:00:00Z");

/** Guarda uma leitura para cada organização; devolve quantas vezes cada uma foi ao "banco". */
async function guardarLeituras() {
  const lerA = vi.fn(async () => "a");
  const lerB = vi.fn(async () => "b");
  await lembrar(ORG_A, ["base-fixa"], lerA);
  await lembrar(ORG_B, ["base-fixa"], lerB);
  return {
    lerA,
    lerB,
    async releer() {
      await lembrar(ORG_A, ["base-fixa"], lerA);
      await lembrar(ORG_B, ["base-fixa"], lerB);
    },
  };
}

beforeEach(() => {
  zerarCacheDoPainel();
  transacao.falhar = false;
});

const acoes = {
  executarAcaoDaRoleta: () =>
    executarAcaoDaRoleta(pool, { organizationId: ORG_A, actorUserId: "u", agora: AGORA, acao: "atribuir", fila_id: "fila", lead_id: "lead" }),
  zerarCicloDaFila: () => zerarCicloDaFila(pool, ORG_A, "fila", AGORA),
};

describe.each(Object.entries(acoes))("%s", (_nome, agir) => {
  it("depois do commit, invalida só o cache da organização", async () => {
    const { lerA, lerB, releer } = await guardarLeituras();
    await agir();
    await releer();
    expect(lerA).toHaveBeenCalledTimes(2);
    expect(lerB).toHaveBeenCalledTimes(1);
  });

  it("transação que falha não invalida", async () => {
    const { lerA, releer } = await guardarLeituras();
    transacao.falhar = true;
    await expect(agir()).rejects.toThrow("rollback");
    await releer();
    expect(lerA).toHaveBeenCalledTimes(1);
  });
});
