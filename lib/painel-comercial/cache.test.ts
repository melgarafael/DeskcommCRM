import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "@/lib/db";

import {
  criarSemaforo,
  dbDoPainel,
  invalidarCacheDoPainel,
  lembrar,
  LIMITE_DE_CONSULTAS,
  MAX_ENTRADAS_NO_CACHE,
  semaforoDoPainel,
  TTL_DO_CACHE_MS,
  zerarCacheDoPainel,
} from "./cache";
import { mudarConfigDoPainel } from "./config-servidor";
import { baseDoPainel, ligacoesDoPainel, nomesDoPainel } from "./leituras-do-painel";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const JANELA = { inicio: new Date("2026-12-01T03:00:00Z"), fim: new Date("2026-12-16T03:00:00Z") };

/** Um banco que conta as consultas e responde vazio (o que importa aqui é QUANTAS vezes ele é chamado). */
function bancoQueConta() {
  const consultas: { sql: string; params: readonly unknown[] }[] = [];
  const db: Db = {
    query: async <T,>(sql: string, params: readonly unknown[] = []) => {
      consultas.push({ sql, params });
      return [] as T[];
    },
    queryOne: async <T,>(sql: string, params: readonly unknown[] = []) => {
      consultas.push({ sql, params });
      return null as T | null;
    },
  };
  return { db, consultas };
}

/** Uma promessa que o teste resolve ou rejeita quando quiser. */
function adiada<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promessa, resolve, reject };
}

const umTick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  zerarCacheDoPainel();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("cache das leituras do painel", () => {
  it("a segunda chamada igual não consulta o banco", async () => {
    const { db, consultas } = bancoQueConta();
    await baseDoPainel(db, ORG_A, JANELA);
    const depoisDaPrimeira = consultas.length;
    expect(depoisDaPrimeira).toBe(6);
    await baseDoPainel(db, ORG_A, JANELA);
    expect(consultas).toHaveLength(depoisDaPrimeira);
  });

  it("os leads são lidos uma vez por organização, não uma por período", async () => {
    const { db, consultas } = bancoQueConta();
    const outra = { inicio: new Date("2026-11-01T03:00:00Z"), fim: new Date("2026-12-01T03:00:00Z") };
    await baseDoPainel(db, ORG_A, JANELA);
    await baseDoPainel(db, ORG_A, outra);
    const leads = consultas.filter((c) => c.sql.includes("from public.crm_leads") && c.sql.includes("as campos"));
    expect(leads).toHaveLength(1);
    // As 3 da janela, uma vez por período; as 3 fixas, uma vez só.
    expect(consultas).toHaveLength(9);
  });

  it("o TTL vence e a leitura volta ao banco", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    const ler = vi.fn(async () => "valor");
    await lembrar(ORG_A, ["x"], ler);
    vi.setSystemTime(Date.now() + TTL_DO_CACHE_MS - 1);
    await lembrar(ORG_A, ["x"], ler);
    expect(ler).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await lembrar(ORG_A, ["x"], ler);
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("organizações diferentes nunca dividem resultado", async () => {
    const lerA = vi.fn(async () => "dados da A");
    const lerB = vi.fn(async () => "dados da B");
    expect(await lembrar(ORG_A, ["base", "p"], lerA)).toBe("dados da A");
    expect(await lembrar(ORG_B, ["base", "p"], lerB)).toBe("dados da B");
    expect(await lembrar(ORG_A, ["base", "p"], lerB)).toBe("dados da A");
    expect(lerB).toHaveBeenCalledTimes(1);

    const { db, consultas } = bancoQueConta();
    await baseDoPainel(db, ORG_A, JANELA);
    await baseDoPainel(db, ORG_B, JANELA);
    expect(consultas.filter((c) => c.params[0] === ORG_A)).toHaveLength(6);
    expect(consultas.filter((c) => c.params[0] === ORG_B)).toHaveLength(6);
  });

  it("o que muda a resposta muda a chave: período, campanhas, modo público", async () => {
    const { db, consultas } = bancoQueConta();
    const outra = { inicio: JANELA.inicio, fim: new Date("2026-12-17T03:00:00Z") };
    await ligacoesDoPainel(db, ORG_A, [1, 2], JANELA, "America/Sao_Paulo");
    await ligacoesDoPainel(db, ORG_A, [2, 1], JANELA, "America/Sao_Paulo"); // mesma lista, outra ordem
    expect(consultas).toHaveLength(1);
    await ligacoesDoPainel(db, ORG_A, [1, 2, 3], JANELA, "America/Sao_Paulo");
    await ligacoesDoPainel(db, ORG_A, [1, 2], outra, "America/Sao_Paulo");
    expect(consultas).toHaveLength(3);

    const u = "00000000-0000-4000-8000-0000000000bb";
    await nomesDoPainel(db, ORG_A, [u], { semEmail: true });
    await nomesDoPainel(db, ORG_A, [u]);
    const nomes = consultas.filter((c) => c.sql.includes("fn_nomes_dos_membros"));
    expect(nomes.map((c) => c.params[2])).toEqual([true, false]);
  });

  it("chamadas simultâneas iguais esperam a mesma leitura", async () => {
    const d = adiada<string>();
    const ler = vi.fn(() => d.promessa);
    const p1 = lembrar(ORG_A, ["x"], ler);
    const p2 = lembrar(ORG_A, ["x"], ler);
    const p3 = lembrar(ORG_A, ["x"], ler);
    expect(ler).toHaveBeenCalledTimes(1);
    d.resolve("pronto");
    expect(await Promise.all([p1, p2, p3])).toEqual(["pronto", "pronto", "pronto"]);
  });

  it("erro não fica guardado: a próxima chamada lê de novo", async () => {
    const ler = vi.fn().mockRejectedValueOnce(new Error("caiu")).mockResolvedValueOnce("ok");
    await expect(lembrar(ORG_A, ["x"], ler)).rejects.toThrow("caiu");
    expect(await lembrar(ORG_A, ["x"], ler)).toBe("ok");
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("invalidar zera só a organização pedida", async () => {
    const lerA = vi.fn(async () => "a");
    const lerB = vi.fn(async () => "b");
    await lembrar(ORG_A, ["x"], lerA);
    await lembrar(ORG_B, ["x"], lerB);
    invalidarCacheDoPainel(ORG_A);
    await lembrar(ORG_A, ["x"], lerA);
    await lembrar(ORG_B, ["x"], lerB);
    expect(lerA).toHaveBeenCalledTimes(2);
    expect(lerB).toHaveBeenCalledTimes(1);
  });

  it("leitura em voo durante a invalidação não reinstala o valor velho", async () => {
    const d = adiada<string>();
    const p = lembrar(ORG_A, ["x"], () => d.promessa);
    invalidarCacheDoPainel(ORG_A);
    d.resolve("velho");
    expect(await p).toBe("velho");
    expect(await lembrar(ORG_A, ["x"], async () => "novo")).toBe("novo");
  });

  it("gravar a configuração invalida o cache da organização", async () => {
    const ler = vi.fn(async () => "valor");
    await lembrar(ORG_A, ["x"], ler);
    const cliente = {
      query: async (sql: string) => (sql.includes("for update") ? { rows: [{ settings: {} }] } : { rows: [] }),
      release: () => undefined,
    };
    const pool = { connect: async () => cliente } as unknown as Parameters<typeof mudarConfigDoPainel>[0];
    await mudarConfigDoPainel(pool, ORG_A, (atual) => atual);
    await lembrar(ORG_A, ["x"], ler);
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("passou do teto de entradas, sai a usada há mais tempo", async () => {
    const ler = vi.fn(async () => "v");
    for (let i = 0; i < MAX_ENTRADAS_NO_CACHE; i++) await lembrar(ORG_A, [i], ler);
    await lembrar(ORG_A, [0], ler); // a 0 foi usada agora: a 1 passa a ser a mais antiga
    await lembrar(ORG_A, ["nova"], ler);
    const antes = ler.mock.calls.length;
    await lembrar(ORG_A, [0], ler);
    expect(ler.mock.calls.length).toBe(antes);
    await lembrar(ORG_A, [1], ler);
    expect(ler.mock.calls.length).toBe(antes + 1);
  });
});

describe("semáforo das consultas", () => {
  it("com N chamadas simultâneas, no máximo o limite roda ao mesmo tempo", async () => {
    const sem = criarSemaforo(3);
    let rodando = 0;
    let pico = 0;
    const pendentes = Array.from({ length: 10 }, () => adiada<void>());
    const tarefas = pendentes.map((d) =>
      sem.executar(async () => {
        rodando++;
        pico = Math.max(pico, rodando);
        await d.promessa;
        rodando--;
      }),
    );
    await umTick();
    expect(sem.emUso()).toBe(3);
    expect(sem.naFila()).toBe(7);
    for (const d of pendentes) {
      d.resolve();
      await umTick();
    }
    await Promise.all(tarefas);
    expect(pico).toBe(3);
    expect(sem.emUso()).toBe(0);
    expect(sem.naFila()).toBe(0);
  });

  it("erro numa chamada libera a vaga", async () => {
    const sem = criarSemaforo(1);
    await expect(sem.executar(async () => Promise.reject(new Error("falhou")))).rejects.toThrow("falhou");
    expect(sem.emUso()).toBe(0);
    expect(await sem.executar(async () => "depois")).toBe("depois");
  });

  it("a porta do painel passa toda consulta pelo semáforo do processo, sem pegar duas vagas", async () => {
    const pendentes: (() => void)[] = [];
    const db: Db = {
      query: <T,>() =>
        new Promise<T[]>((resolve) => {
          pendentes.push(() => resolve([]));
        }),
      queryOne: async <T,>() => null as T | null,
    };
    const porta = dbDoPainel(dbDoPainel(db));
    expect(porta).toBe(dbDoPainel(porta));
    const consultas = Array.from({ length: LIMITE_DE_CONSULTAS + 4 }, () => porta.query("select 1"));
    await umTick();
    expect(pendentes).toHaveLength(LIMITE_DE_CONSULTAS);
    expect(semaforoDoPainel().naFila()).toBe(4);
    while (pendentes.length) {
      pendentes.shift()!();
      await umTick();
    }
    await Promise.all(consultas);
    expect(semaforoDoPainel().emUso()).toBe(0);
  });

  it("outra cópia do módulo (bundler) reconhece a porta já embrulhada e não pega segunda vaga", async () => {
    const pendentes: (() => void)[] = [];
    const db: Db = {
      query: <T,>() =>
        new Promise<T[]>((resolve) => {
          pendentes.push(() => resolve([]));
        }),
      queryOne: async <T,>() => null as T | null,
    };
    const daPrimeira = dbDoPainel(db);
    vi.resetModules();
    const segunda = await import("./cache");
    expect(segunda.dbDoPainel).not.toBe(dbDoPainel);
    expect(segunda.dbDoPainel(daPrimeira)).toBe(daPrimeira);

    // Embrulhada pela segunda cópia, o teto cheio ainda anda (com vaga dupla, travaria).
    const porta = segunda.dbDoPainel(daPrimeira);
    const consultas = Array.from({ length: LIMITE_DE_CONSULTAS * 2 }, () => porta.query("select 1"));
    await umTick();
    expect(pendentes).toHaveLength(LIMITE_DE_CONSULTAS);
    while (pendentes.length) {
      pendentes.shift()!();
      await umTick();
    }
    await Promise.all(consultas);
    expect(semaforoDoPainel().emUso()).toBe(0);
  });

  it("a base inteira (6 consultas) roda no máximo o limite de cada vez", async () => {
    let rodando = 0;
    let pico = 0;
    const db: Db = {
      query: async <T,>() => {
        rodando++;
        pico = Math.max(pico, rodando);
        await umTick();
        rodando--;
        return [] as T[];
      },
      queryOne: async <T,>() => null as T | null,
    };
    await baseDoPainel(db, ORG_A, JANELA);
    expect(pico).toBeLessThanOrEqual(LIMITE_DE_CONSULTAS);
    expect(pico).toBeGreaterThan(0);
  });
});
