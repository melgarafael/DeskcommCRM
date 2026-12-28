/**
 * O estado do verificador no banco (desenho: C2, passo 10; C7).
 *
 * `busca.test.ts` dubla `lib/instalacao/config` inteiro, então não enxerga a
 * consulta que sustenta a regra "o piso não anda para trás com dois processos
 * do app": a troca condicionada ao valor que foi lido. Aqui o `config` é o de
 * verdade, por cima de uma tabela em memória que APLICA os filtros que recebe —
 * tirar um filtro da consulta muda o que este arquivo observa.
 *
 * O que NÃO está aqui: o Postgres. A atomicidade da troca é dele; este arquivo
 * prova que a consulta pede a troca condicionada, não que o banco a cumpre.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Linha {
  chave: string;
  valor: string | null;
  eh_segredo: boolean;
}

const h = vi.hoisted(() => ({
  tabela: new Map<string, Linha>(),
  foraDoAr: false,
}));

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/crypto/aes_gcm", () => ({
  encryptKey: () => {
    throw new Error("este arquivo não grava segredo");
  },
  decryptKey: () => "",
  bufToBytea: () => "",
  byteaToBuffer: () => Buffer.alloc(0),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const filtros: Array<(linha: Linha) => boolean> = [];
      let troca: Partial<Linha> | null = null;
      const executar = () => {
        if (h.foraDoAr) return { data: null, error: { message: "banco fora do ar" } };
        const achadas = [...h.tabela.values()].filter((linha) => filtros.every((passa) => passa(linha)));
        if (troca) for (const linha of achadas) Object.assign(linha, troca);
        return { data: achadas.map((linha) => ({ ...linha })), error: null };
      };
      const consulta = {
        select: () => consulta,
        update: (valores: Partial<Linha>) => {
          troca = valores;
          return consulta;
        },
        eq: (coluna: keyof Linha, valor: string | boolean) => {
          filtros.push((linha) => linha[coluna] === valor);
          return consulta;
        },
        in: (coluna: keyof Linha, valores: readonly string[]) => {
          filtros.push((linha) => valores.includes(String(linha[coluna])));
          return consulta;
        },
        abortSignal: () => consulta,
        maybeSingle: async () => {
          const { data, error } = executar();
          return { data: data?.[0] ?? null, error };
        },
        upsert: async (linha: Linha, opcoes: { ignoreDuplicates?: boolean }) => {
          if (h.foraDoAr) return { error: { message: "banco fora do ar" } };
          if (!h.tabela.has(linha.chave) || !opcoes.ignoreDuplicates) {
            h.tabela.set(linha.chave, { chave: linha.chave, valor: linha.valor, eh_segredo: linha.eh_segredo });
          }
          return { error: null };
        },
        // A consulta é aguardada direto (`await ...select("chave")`), como a do cliente de verdade.
        then: <T>(resolver: (resposta: ReturnType<typeof executar>) => T) => Promise.resolve(executar()).then(resolver),
      };
      return consulta;
    },
  }),
}));

import { avancarVerificador, lerEstadoDosRecados, lerVerificador, type EstadoDoVerificador } from "./estado";
import { marcaDe } from "./exibicao";

const VERIFICADOR = "RECADOS_VERIFICADOR";
const IDS = ["R1", "R0"];
const ms = (hora: string) => Date.parse(`2027-01-12T${hora}:00.000Z`);
const iso = (hora: string) => `2027-01-12T${hora}:00.000Z`;

function gravada(chave: string, valor: string): void {
  h.tabela.set(chave, { chave, valor, eh_segredo: false });
}

function noBanco(): unknown {
  const linha = h.tabela.get(VERIFICADOR);
  return linha?.valor ? JSON.parse(linha.valor) : null;
}

async function lido(): Promise<EstadoDoVerificador> {
  const estado = await lerVerificador(IDS);
  if (estado === "erro") throw new Error("a leitura do verificador falhou");
  return estado;
}

beforeEach(() => {
  h.tabela.clear();
  h.foraDoAr = false;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("o verificador com dois processos do app: a gravação só passa sobre o estado que foi lido", () => {
  it("os dois leram o mesmo estado: a segunda gravação NÃO passa, e o banco fica com a primeira", async () => {
    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("12:00") }, revogadas: [] }));
    const [um, outro] = [await lido(), await lido()];

    expect(await avancarVerificador(um, new Map([["R1", ms("20:00")]]), [])).toBe(true);
    expect(await avancarVerificador(outro, new Map([["R1", ms("13:00")]]), ["R9"])).toBe(false);
    expect(noBanco()).toEqual({ pisos: { R1: iso("20:00") }, revogadas: [] });

    // Relido, o segundo SOMA ao que o primeiro deixou: a marca maior fica, a revogação entra.
    expect(await avancarVerificador(await lido(), new Map([["R1", ms("13:00")], ["R0", ms("13:00")]]), ["R9"])).toBe(true);
    expect(noBanco()).toEqual({ pisos: { R1: iso("20:00"), R0: iso("13:00") }, revogadas: ["R9"] });
  });

  it("sem linha ainda: os dois tentam criar, só o primeiro cria", async () => {
    const [um, outro] = [await lido(), await lido()];
    expect(um.cru).toBeNull();

    expect(await avancarVerificador(um, new Map([["R1", ms("20:00")]]), [])).toBe(true);
    expect(await avancarVerificador(outro, new Map([["R1", ms("13:00")]]), [])).toBe(false);
    expect(noBanco()).toEqual({ pisos: { R1: iso("20:00") }, revogadas: [] });
  });

  it("sem nada a mudar, a gravação ainda responde se o estado lido é o do banco", async () => {
    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("12:00") }, revogadas: [] }));
    const antes = await lido();
    expect(await avancarVerificador(antes, new Map(), [])).toBe(true);
    expect(noBanco()).toEqual({ pisos: { R1: iso("12:00") }, revogadas: [] });

    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("20:00") }, revogadas: [] }));
    expect(await avancarVerificador(antes, new Map(), [])).toBe(false);
    expect(noBanco()).toEqual({ pisos: { R1: iso("20:00") }, revogadas: [] });
  });

  it("a marca nunca anda para trás", async () => {
    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("12:00") }, revogadas: ["R7"] }));
    expect(await avancarVerificador(await lido(), new Map([["R1", ms("11:00")]]), [])).toBe(true);
    expect(noBanco()).toEqual({ pisos: { R1: iso("12:00") }, revogadas: ["R7"] });
  });

  it("banco fora do ar → erro, com linha e sem linha; nada é dado como gravado", async () => {
    const semLinha = await lido();
    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("12:00") }, revogadas: [] }));
    const comLinha = await lido();

    h.foraDoAr = true;
    expect(await lerVerificador(IDS)).toBe("erro");
    expect(await avancarVerificador(semLinha, new Map([["R1", ms("20:00")]]), [])).toBe("erro");
    expect(await avancarVerificador(comLinha, new Map([["R1", ms("20:00")]]), [])).toBe("erro");
    expect(noBanco()).toEqual({ pisos: { R1: iso("12:00") }, revogadas: [] });
  });
});

describe("o formato anterior do verificador é lido e somado, nunca escrito", () => {
  it("vale a marca maior e a união das revogadas; a próxima gravação leva tudo para a linha atual", async () => {
    gravada("RECADOS_PISO_R1", iso("13:00"));
    gravada("RECADOS_CHAVES_REVOGADAS", "R7, R8");
    gravada(VERIFICADOR, JSON.stringify({ pisos: { R1: iso("11:00"), R5: iso("09:00") }, revogadas: ["R7"] }));

    const estado = await lido();
    expect([...estado.pisos]).toEqual([
      ["R1", ms("13:00")],
      ["R5", ms("09:00")],
    ]);
    expect([...estado.revogadas].sort()).toEqual(["R7", "R8"]);

    expect(await avancarVerificador(estado, new Map(), [])).toBe(true);
    expect(noBanco()).toEqual({ pisos: { R1: iso("13:00"), R5: iso("09:00") }, revogadas: ["R7", "R8"] });
    expect(h.tabela.get("RECADOS_PISO_R1")?.valor).toBe(iso("13:00"));
    expect(h.tabela.get("RECADOS_CHAVES_REVOGADAS")?.valor).toBe("R7, R8");
  });

  it("sem a linha atual, o estado anterior sozinho já sustenta o piso e as revogadas", async () => {
    gravada("RECADOS_PISO_R0", iso("10:00"));
    gravada("RECADOS_CHAVES_REVOGADAS", "R1");
    const estado = await lido();
    expect(estado.cru).toBeNull();
    expect([...estado.pisos]).toEqual([["R0", ms("10:00")]]);
    expect([...estado.revogadas]).toEqual(["R1"]);
  });
});

describe("as marcas dos recados: o id é só um nome", () => {
  // `string`, e não o literal: com o literal o TypeScript lê `marcas[HERDADO]` como o `constructor` herdado.
  const HERDADO = "constructor" as string;

  async function marcasLidas() {
    const estado = await lerEstadoDosRecados(IDS);
    if (estado === "erro") throw new Error("a leitura do estado falhou");
    return estado.marcas;
  }

  it("id sem marca que tem nome de algo que todo objeto herda → sem marca, também para quem lê o dicionário direto", async () => {
    gravada("RECADOS_MARCAS", JSON.stringify({ "aviso-um": "visto" }));
    const marcas = await marcasLidas();
    expect(marcas[HERDADO]).toBeUndefined();
    expect(HERDADO in marcas).toBe(false);
    expect(marcaDe(marcas, HERDADO)).toBeUndefined();
    expect(Object.entries(marcas)).toEqual([["aviso-um", "visto"]]);
  });

  it("e a marca gravada para esse id é lida de volta", async () => {
    gravada("RECADOS_MARCAS", JSON.stringify({ [HERDADO]: "dispensado" }));
    const marcas = await marcasLidas();
    expect(marcas[HERDADO]).toBe("dispensado");
    expect(marcaDe(marcas, HERDADO)).toBe("dispensado");
  });
});
