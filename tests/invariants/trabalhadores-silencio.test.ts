import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PASSOS, rodarRelogio } from "@/lib/trabalhadores/relogio";

import { bancoDoNucleo } from "../support/trabalhadores-nucleo";
import {
  abrirEmpresa, criar, encerrar, entregar, execucoes, instalar, mudar, pool, reivindicar, reivindicarSempre, sinal, tarefa, valor, type Trabalho,
} from "./trabalhadores-apoio";

/** O executor que cai sem avisar. O relógio do processo é simulado; a hora do banco, movendo as datas. */
let agora = 0;
beforeAll(async () => {
  await instalar();
});
beforeEach(() => {
  vi.spyOn(performance, "now").mockImplementation(() => agora);
});
afterEach(async () => {
  vi.restoreAllMocks();
  agora += 3_600_000;
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const passos = PASSOS.filter((p) => ["silencio", "varrer"].includes(p.nome));
const bater = async () => {
  const r = await rodarRelogio(bancoDoNucleo(pool), [], "pedido-ficticio", passos);
  expect(r.falharam).toEqual([]);
  return r.feitos.silencio;
};
/** Um minuto passa: no processo e, para esta execução, no banco. */
async function minutos(t: Trabalho, quantos: number, antes: () => Promise<unknown> = async () => undefined, adiantada = 0) {
  const feitos: (number | undefined)[] = [];
  for (let i = 0; i < quantos; i += 1) {
    agora += 60_000 - (i === quantos - 1 ? adiantada : 0);
    await pool.query(
      `update public.trabalhadores_execucoes set iniciada_em = iniciada_em - interval '1 minute', prazo_em = prazo_em - interval '1 minute' where id = $1`,
      [t.execucao_id],
    );
    await antes();
    feitos.push(await bater());
  }
  return feitos;
}
/** O último sinal veio há `quantos` minutos, na hora do banco. */
const calada = (t: Trabalho, quantos: number) =>
  pool.query(
    "update public.trabalhadores_execucoes set ultimo_sinal_em = now() - make_interval(mins => $2), iniciada_em = now() - make_interval(mins => $2) where id = $1",
    [t.execucao_id, quantos],
  );
const comecar = async () => {
  const e = await abrirEmpresa();
  const id = await criar(e);
  return { e, id, t: await reivindicarSempre() };
};

describe("execução sem sinal", () => {
  it("libera a vaga em cinco minutos de silêncio, e a tarefa tenta de novo", async () => {
    const { id, t } = await comecar();
    await calada(t, 6);
    await bater();
    expect(await minutos(t, 4)).toEqual([0, 0, 0, 0]);
    expect([await execucoes(id), await reivindicar()]).toEqual([["rodando"], null]);
    expect(await minutos(t, 1)).toEqual([1]);
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "na_fila"]);
    expect((await reivindicarSempre()).continua_de).toBe(t.execucao_id);
    // A antiga volta a falar: já não manda em nada.
    expect([await sinal(t), await encerrar(t)]).toEqual(["pare", "falhou"]);
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "rodando"]);
  });

  it("a batida que chega um pouco adiantada também libera", async () => {
    const { id, t } = await comecar();
    await calada(t, 6);
    await bater();
    expect(await minutos(t, 5, undefined, 400)).toEqual([0, 0, 0, 0, 1]);
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "na_fila"]);
  });

  it("a segunda queda seguida encerra a tarefa, sem repetir para sempre", async () => {
    const { id, t } = await comecar();
    for (const execucao of [t, null]) {
      const esta = execucao ?? (await reivindicarSempre());
      await calada(esta, 6);
      await bater();
      await minutos(esta, 5);
    }
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "falhou/executor_caiu"]);
    expect([await tarefa(id), await reivindicar()]).toEqual(["falhou/executor_caiu", null]);
  });

  it("quem avisa segue trabalhando", async () => {
    const { id, t } = await comecar();
    await bater();
    expect(await minutos(t, 12, () => sinal(t))).toEqual(Array(12).fill(0));
    expect(await execucoes(id)).toEqual(["rodando"]);
  });

  it("o aplicativo ficou fora do ar: a contagem recomeça, e a execução viva não é perdida", async () => {
    const { id, t } = await comecar();
    await calada(t, 15);
    await bater();
    agora += 15 * 60_000;
    expect(await bater()).toBe(0);
    expect(await execucoes(id)).toEqual(["rodando"]);
    expect(await sinal(t)).toBe("continue");
    expect(await minutos(t, 4)).toEqual([0, 0, 0, 0]);
    expect(await execucoes(id)).toEqual(["rodando"]);
  });

  it("o que ela já entregou vale: fecha como concluída", async () => {
    const { id, t } = await comecar();
    await entregar(t);
    await calada(t, 6);
    await bater();
    await minutos(t, 5);
    expect(await execucoes(id)).toEqual(["concluida"]);
  });

  it("cancelada pela pessoa e sem resposta do executor: fecha como cancelada", async () => {
    const { e, id, t } = await comecar();
    await mudar(e, id, "cancelar");
    await calada(t, 6);
    await bater();
    await minutos(t, 5);
    expect(await execucoes(id)).toEqual(["cancelada/cancelada_pela_pessoa"]);
    expect(await tarefa(id)).toMatch(/^cancelada/);
  });

  it("o sinal que chega no meio da conta vence", async () => {
    const { id, t } = await comecar();
    await calada(t, 6);
    await bater();
    await minutos(t, 4);
    const banco = bancoDoNucleo(pool);
    const comSinalNoMeio = new Proxy(banco, {
      get(alvo, nome) {
        if (nome !== "from") return Reflect.get(alvo, nome) as unknown;
        return (tabela: string) => {
          const consulta = alvo.from(tabela);
          return {
            select: (colunas: string) => ({
              in: async (coluna: string, valores: string[]) => {
                const lida = await consulta.select(colunas).in(coluna, valores);
                await sinal(t);
                return lida;
              },
            }),
            update: consulta.update.bind(consulta),
          };
        };
      },
    });
    agora += 60_000;
    expect((await rodarRelogio(comSinalNoMeio, [], "pedido-ficticio", passos)).feitos).toMatchObject({ silencio: 0 });
    expect(await execucoes(id)).toEqual(["rodando"]);
    expect(await valor<boolean>("select prazo_em > now() from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe(true);
  });
});
