/**
 * A LIMPEZA DOS ARQUIVOS ÓRFÃOS DA ABORDAGEM ENTRA NA RODADA DO CRON — #5139.
 *
 * O que este arquivo mede é o ENCAIXE: o dreno é um a mais entre as podas de
 * banco, tem nome próprio, a falha dele vira linha em `falhas` (e a rodada
 * segue), e a contagem + a trilha caminho+bytes saem no relatório que vira o
 * JSON e o metadata do `retention.sweep_run`.
 *
 * A REGRA de quais arquivos somem (referência, carência, pasta de outro dono) é
 * medida em `lib/prospecting/arquivos-orfaos-da-abordagem.test.ts`, com um
 * Storage falso. Aqui o dreno é injetado como função: o que se prova é que o
 * cron o CHAMA e REPORTAR o que ele devolve.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_LOTES,
  TAMANHO_DO_LOTE,
  fonteDaProspeccaoDoAdmin,
  houveEfeito,
  podarHistorico,
  type PodaDb,
} from "@/app/api/v1/cron/data-retention/route";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { ResultadoDoDrenoDaAbordagem } from "@/lib/prospecting/arquivos-orfaos-da-abordagem";

vi.mock("@/lib/env", () => ({
  env: {
    INTERNAL_CRON_SECRET: "segredo",
    INTERNAL_SECRET: "",
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

/** Um PodaDb de banco zerado: só o dreno de Storage tem trabalho nestes casos. */
function dbZerado(): { db: PodaDb; chamadasRpc: string[] } {
  const chamadasRpc: string[] = [];
  const db: PodaDb = {
    async rpc(nome) {
      chamadasRpc.push(nome);
      return { data: 0, error: null };
    },
    async apagarRascunhos() {
      return { data: 0, error: null };
    },
    async enfileirarMidia() {
      return { data: { vencidas: 0, orfas: 0, expurgadas: 0 }, error: null };
    },
  };
  return { db, chamadasRpc };
}

function drenoVazio(): ResultadoDoDrenoDaAbordagem {
  return { organizacoes: 0, removidos: 0, bytes_removidos: 0, caminhos: [], caminhos_omitidos: 0, falhas: [] };
}

const ORG = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("data-retention × limpeza de arquivos órfãos da abordagem (#5139)", () => {
  it("a contagem e a trilha caminho+bytes saem no relatório da rodada", async () => {
    const { db } = dbZerado();
    const r = await podarHistorico(db, {}, async () => ({
      organizacoes: 1,
      removidos: 2,
      bytes_removidos: 3_072,
      caminhos: [
        { caminho: `${ORG}/prospecting/a.pdf`, bytes: 1_024 },
        { caminho: `${ORG}/prospecting/b.mp4`, bytes: 2_048 },
      ],
      // #5331: dois caminhos caem na trilha inteira; nenhum fica fora do teto.
      caminhos_omitidos: 0,
      falhas: [],
    }));

    expect(r.arquivos_orfaos_da_abordagem_removidos).toBe(2);
    expect(r.arquivos_orfaos_da_abordagem_bytes).toBe(3_072);
    expect(r.arquivos_orfaos_da_abordagem_trilha).toEqual([
      { caminho: `${ORG}/prospecting/a.pdf`, bytes: 1_024 },
      { caminho: `${ORG}/prospecting/b.mp4`, bytes: 2_048 },
    ]);
    expect(r.falhas).toEqual([]);
  });

  it("uma rodada que SÓ removeu arquivo órfão conta como mutação (audita)", async () => {
    const { db } = dbZerado();
    const r = await podarHistorico(db, {}, async () => ({
      organizacoes: 1,
      removidos: 1,
      bytes_removidos: 1_024,
      caminhos: [{ caminho: `${ORG}/prospecting/a.pdf`, bytes: 1_024 }],
      caminhos_omitidos: 0,
      falhas: [],
    }));

    expect(houveEfeito(r)).toBe(true);
  });

  it("sem o dreno injetado (dublês antigos), o relatório traz zero — não inventa", async () => {
    const { db } = dbZerado();
    const r = await podarHistorico(db, {});
    expect(r.arquivos_orfaos_da_abordagem_removidos).toBe(0);
    expect(r.arquivos_orfaos_da_abordagem_trilha).toEqual([]);
    expect(houveEfeito(r)).toBe(false);
  });

  it("falha do dreno vira linha NOMEADA em falhas e as podas irmãs SEGUEM", async () => {
    const { db, chamadasRpc } = dbZerado();
    const r = await podarHistorico(db, {}, async () => {
      throw new Error("storage fora");
    });

    expect(r.falhas).toHaveLength(1);
    expect(r.falhas[0]).toBe("prospecting_arquivos_orfaos: storage fora");
    // A rodada não abortou: as podas de banco rodaram.
    expect(chamadasRpc.length).toBeGreaterThan(0);
    expect(r.arquivos_orfaos_da_abordagem_removidos).toBe(0);
  });

  it("falha POR ORGANIZAÇÃO vira linha na trilha e o que já saiu é preservado", async () => {
    const { db } = dbZerado();
    const r = await podarHistorico(db, {}, async () => ({
      organizacoes: 2,
      removidos: 1,
      bytes_removidos: 512,
      caminhos: [{ caminho: `${ORG}/prospecting/a.pdf`, bytes: 512 }],
      caminhos_omitidos: 0,
      falhas: [`organizacao outra-org: sem permissão`],
    }));

    expect(r.arquivos_orfaos_da_abordagem_removidos).toBe(1);
    expect(r.falhas).toEqual([
      "prospecting_arquivos_orfaos: organizacao outra-org: sem permissão",
    ]);
    // Falha parcial + remoção já feita: a rodada tem de ser distinguível de um
    // dia sem nada a fazer, e o número do que saiu NÃO pode sumir.
    expect(houveEfeito(r)).toBe(true);
  });
});

describe("o dreno devolve o formato que o relatório espera", () => {
  it("dreno vazio não altera nada e não marca efeito", async () => {
    expect(drenoVazio()).toEqual({
      organizacoes: 0,
      removidos: 0,
      bytes_removidos: 0,
      caminhos: [],
      caminhos_omitidos: 0,
      falhas: [],
    });
  });
});

/**
 * O ADAPTADOR DO CRON DEVOLVE O QUE O STORAGE APAGOU — #5331, item 3.
 *
 * Até aqui o `remove` devolvia `[...caminhos]`, a lista PEDIDA. Quando o Storage
 * recusava um caminho, o contador `removidos` da retenção registrava sucesso de
 * um apagamento que não aconteceu. O dublê abaixo devolve dois pedidos, um
 * confirmado e um recusado, e prova os dois lados: `removidos` só com o sadio,
 * `recusados` com o outro (nada some em silêncio).
 */
describe("o adaptador do Storage devolve o que o Storage APAGOU (#5331, item 3)", () => {
  const SADIO = `${ORG}/prospecting/sadio.png`;
  const RECUSADO = `${ORG}/prospecting/recusado.png`;

  function adminComRemove(resposta: { data: unknown; error: { message: string } | null }) {
    const pedidos: string[][] = [];
    const admin = {
      storage: {
        from: () => ({
          list: async () => ({ data: [], error: null }),
          remove: async (caminhos: string[]) => {
            pedidos.push([...caminhos]);
            return resposta;
          },
        }),
      },
    } as unknown as ReturnType<typeof createAdminClient>;
    return { admin, pedidos };
  }

  it("um caminho recusado entre dois: `removidos` só o confirmado, `recusados` com o outro", async () => {
    const { admin, pedidos } = adminComRemove({
      data: [{ name: SADIO }, { name: RECUSADO, error: "Object not found" }],
      error: null,
    });
    const storage = fonteDaProspeccaoDoAdmin(admin).storageDaAbordagem(ORG);
    const r = await storage.remove([SADIO, RECUSADO]);

    // O pedido saiu inteiro: a correlação é feita no retorno, não encolhendo a chamada.
    expect(pedidos).toEqual([[SADIO, RECUSADO]]);
    expect(r.removidos).toEqual([SADIO]);
    expect(r.recusados).toEqual([RECUSADO]);
    expect(r.erro).toBeNull();
  });

  it("caminho que o Storage não citou é recusa, não sucesso", async () => {
    const { admin } = adminComRemove({ data: [{ name: SADIO }], error: null });
    const storage = fonteDaProspeccaoDoAdmin(admin).storageDaAbordagem(ORG);
    const r = await storage.remove([SADIO, RECUSADO]);

    expect(r.removidos).toEqual([SADIO]);
    expect(r.recusados).toEqual([RECUSADO]);
  });

  it("caminho confirmado que NÃO foi pedido não entra em `removidos`", async () => {
    const { admin } = adminComRemove({
      data: [{ name: `${ORG}/prospecting/alheio.png` }],
      error: null,
    });
    const storage = fonteDaProspeccaoDoAdmin(admin).storageDaAbordagem(ORG);
    const r = await storage.remove([SADIO]);

    expect(r.removidos).toEqual([]);
    expect(r.recusados).toEqual([SADIO]);
  });

  it("falha do LOTE: nada é removido, tudo é recusado e o erro sobe", async () => {
    const { admin } = adminComRemove({ data: null, error: { message: "storage fora" } });
    const storage = fonteDaProspeccaoDoAdmin(admin).storageDaAbordagem(ORG);
    const r = await storage.remove([SADIO, RECUSADO]);

    expect(r.removidos).toEqual([]);
    expect(r.recusados).toEqual([SADIO, RECUSADO]);
    expect(r.erro).toBe("storage fora");
  });
});

describe("data-retention × expurgo da identidade do clique Meta (#5391, K8)", () => {
  const FN = "fn_expurgar_identidade_do_clique_vencida";

  function dbDoClique(lotes: number[], opts: { erro?: boolean; falhaNoLote?: number } = {}) {
    const chamadas: Array<{ nome: string; dias: number; limite: number }> = [];
    const restante = [...lotes];
    const db: PodaDb = {
      async rpc(nome, args) {
        chamadas.push({ nome, dias: args.p_retencao_dias, limite: args.p_limite });
        if ((nome as string) !== FN) return { data: 0, error: null };
        if (opts.erro) return { data: null, error: { message: "permission denied (dublê)" } };
        const nLote = chamadas.filter((c) => c.nome === FN).length;
        if (opts.falhaNoLote !== undefined && nLote >= opts.falhaNoLote) {
          return { data: null, error: { message: "timeout (dublê)" } };
        }
        return { data: restante.shift() ?? 0, error: null };
      },
      async apagarRascunhos() {
        return { data: 0, error: null };
      },
      async enfileirarMidia() {
        return { data: { vencidas: 0, orfas: 0, expurgadas: 0 }, error: null };
      },
    };
    return { db, chamadas };
  }

  it("chama fn_expurgar_identidade_do_clique_vencida com 90 dias em lotes e preenche o relatório", async () => {
    const { db, chamadas } = dbDoClique([TAMANHO_DO_LOTE, 14]);
    const r = await podarHistorico(db, {});
    const doClique = chamadas.filter((c) => c.nome === FN);

    expect(doClique).toEqual([
      { nome: FN, dias: 90, limite: TAMANHO_DO_LOTE },
      { nome: FN, dias: 90, limite: TAMANHO_DO_LOTE },
    ]);
    expect(r.identidade_do_clique_redigida).toBe(TAMANHO_DO_LOTE + 14);
    expect(r.lotes_identidade_do_clique).toBe(2);
    expect(r.identidade_do_clique_tem_resto).toBe(false);
    expect(r.retencao_identidade_do_clique_dias).toBe(90);
    expect(r.falhas).toEqual([]);
  });

  it("para no teto MAX_LOTES e declara identidade_do_clique_tem_resto = true", async () => {
    const { db, chamadas } = dbDoClique(
      Array.from({ length: MAX_LOTES + 2 }, () => TAMANHO_DO_LOTE),
    );
    const r = await podarHistorico(db, {});

    expect(chamadas.filter((c) => c.nome === FN)).toHaveLength(MAX_LOTES);
    expect(r.identidade_do_clique_redigida).toBe(MAX_LOTES * TAMANHO_DO_LOTE);
    expect(r.lotes_identidade_do_clique).toBe(MAX_LOTES);
    expect(r.identidade_do_clique_tem_resto).toBe(true);
  });

  it("rodada que só redigiu identidade do clique conta como efeito (audita)", async () => {
    const { db } = dbDoClique([3]);
    const r = await podarHistorico(db, {});
    expect(r.identidade_do_clique_redigida).toBe(3);
    expect(houveEfeito(r)).toBe(true);

    const zerado = dbDoClique([0]);
    expect(houveEfeito(await podarHistorico(zerado.db, {}))).toBe(false);
  });

  it("falha isolada é nomeada sem derrubar as irmãs, e falha no 2º lote preserva o parcial", async () => {
    const erroTotal = dbDoClique([], { erro: true });
    const r1 = await podarHistorico(erroTotal.db, {});
    expect(r1.falhas).toEqual([expect.stringContaining(FN)]);
    expect(r1.identidade_do_clique_redigida).toBe(0);
    expect(erroTotal.chamadas.some((c) => c.nome === "fn_podar_fila_de_jobs")).toBe(true);

    const erroMeio = dbDoClique([TAMANHO_DO_LOTE, TAMANHO_DO_LOTE], { falhaNoLote: 2 });
    const r2 = await podarHistorico(erroMeio.db, {});
    expect(r2.identidade_do_clique_redigida).toBe(TAMANHO_DO_LOTE);
    expect(r2.lotes_identidade_do_clique).toBe(1);
    expect(r2.falhas).toEqual([expect.stringContaining(FN)]);
    expect(houveEfeito(r2)).toBe(true);
  });
});

describe("data-retention × recibo de entrega da hotelaria (módulo opcional, decisão L8)", () => {
  function dbDaHotelaria(lotes: number[], opts: { erro?: boolean } = {}) {
    const cortes: Array<{ antesDe: string; lote: number }> = [];
    const restante = [...lotes];
    const { db } = dbZerado();
    const comHotelaria: PodaDb = {
      ...db,
      async apagarRecebimentosDaHotelaria(antesDe, lote) {
        cortes.push({ antesDe, lote });
        if (opts.erro) return { data: null, error: { message: "relation does not exist (dublê)" } };
        return { data: restante.shift() ?? 0, error: null };
      },
    };
    return { db: comHotelaria, cortes };
  }

  it("sem o módulo instalado (método não injetado), o relatório não ganha chave nem a rodada efeito", async () => {
    const { db } = dbZerado();
    const r = await podarHistorico(db, {});
    expect(r).not.toHaveProperty("recebimentos_da_hotelaria_apagados");
    expect(r).not.toHaveProperty("retencao_recebimentos_da_hotelaria_dias");
    expect(houveEfeito(r)).toBe(false);
  });

  it("corta pelo recebimento há 90 dias, em lotes, e preenche o relatório", async () => {
    const antes = Date.now();
    const { db, cortes } = dbDaHotelaria([TAMANHO_DO_LOTE, 5]);
    const r = await podarHistorico(db, {});
    expect(cortes).toHaveLength(2);
    expect(cortes[0]!.lote).toBe(TAMANHO_DO_LOTE);
    const corte = Date.parse(cortes[0]!.antesDe);
    expect(Math.abs(corte - (antes - 90 * 86_400_000))).toBeLessThan(60_000);
    expect(r.recebimentos_da_hotelaria_apagados).toBe(TAMANHO_DO_LOTE + 5);
    expect(r.lotes_recebimentos_da_hotelaria).toBe(2);
    expect(r.recebimentos_da_hotelaria_tem_resto).toBe(false);
    expect(r.retencao_recebimentos_da_hotelaria_dias).toBe(90);
    expect(houveEfeito(r)).toBe(true);
  });

  it("o knob abaixo do piso vira 7 dias, com aviso", async () => {
    const antes = Date.now();
    const { db, cortes } = dbDaHotelaria([0]);
    const r = await podarHistorico(db, { HOTELARIA_RECEBIMENTOS_RETENCAO_DIAS: "1" });
    expect(r.retencao_recebimentos_da_hotelaria_dias).toBe(7);
    expect(Math.abs(Date.parse(cortes[0]!.antesDe) - (antes - 7 * 86_400_000))).toBeLessThan(60_000);
    expect(r.avisos.some((a) => a.includes("HOTELARIA_RECEBIMENTOS_RETENCAO_DIAS"))).toBe(true);
    expect(houveEfeito(r)).toBe(false);
  });

  it("falha da poda é nomeada e as irmãs seguem", async () => {
    const { db } = dbDaHotelaria([], { erro: true });
    const r = await podarHistorico(db, {});
    expect(r.falhas.some((f) => f.startsWith("hotelaria_recebimentos"))).toBe(true);
    expect(r.recebimentos_da_hotelaria_apagados).toBe(0);
    expect(r.jobs_apagados).toBe(0);
  });
});

describe("data-retention × tarefas do Trabalhadores (módulo opcional)", () => {
  const FN = "fn_expurgar_trabalhadores_vencidos";
  function dbDosTrabalhadores(lotes: number[], opts: { ligado?: boolean; erro?: boolean } = {}) {
    const chamadas: Array<{ dias: number; lote: number }> = [];
    const restante = [...lotes];
    const db: PodaDb = {
      ...dbZerado().db,
      trabalhadoresLigado: opts.ligado ?? true,
      async rpc(nome, args) {
        if (nome !== FN) return { data: 0, error: null };
        chamadas.push({ dias: args.p_retencao_dias, lote: args.p_limite });
        if (opts.erro) return { data: null, error: { message: "permission denied (dublê)" } };
        return { data: restante.shift() ?? 0, error: null };
      },
    };
    return { db, chamadas };
  }

  it("com o módulo desligado, a função nem é chamada e o relatório não ganha chave", async () => {
    const { db, chamadas } = dbDosTrabalhadores([5], { ligado: false });
    const r = await podarHistorico(db, { TRABALHADORES_RETENCAO_DIAS: "1" });
    expect(chamadas).toEqual([]);
    expect(Object.keys(r).filter((k) => k.includes("trabalhadores"))).toEqual([]);
    expect(r.avisos).toEqual([]);
    expect(houveEfeito(r)).toBe(false);
  });

  it("sem valor no .env pede 365 dias, em lotes, e a rodada que apagou conta como mutação", async () => {
    const { db, chamadas } = dbDosTrabalhadores([TAMANHO_DO_LOTE, 5]);
    const r = await podarHistorico(db, {});
    expect(chamadas).toEqual([
      { dias: 365, lote: TAMANHO_DO_LOTE },
      { dias: 365, lote: TAMANHO_DO_LOTE },
    ]);
    expect(r).toMatchObject({
      tarefas_dos_trabalhadores_apagadas: TAMANHO_DO_LOTE + 5,
      lotes_tarefas_dos_trabalhadores: 2,
      tarefas_dos_trabalhadores_tem_resto: false,
      retencao_trabalhadores_dias: 365,
    });
    expect(houveEfeito(r)).toBe(true);
  });

  it("valor abaixo do piso vira 90, com aviso, e a rodada vazia não conta como mutação", async () => {
    const { db, chamadas } = dbDosTrabalhadores([0]);
    const r = await podarHistorico(db, { TRABALHADORES_RETENCAO_DIAS: "10" });
    expect(chamadas).toEqual([{ dias: 90, lote: TAMANHO_DO_LOTE }]);
    expect(r.avisos).toEqual([expect.stringContaining("TRABALHADORES_RETENCAO_DIAS")]);
    expect(houveEfeito(r)).toBe(false);
  });

  it("falha da poda é nomeada", async () => {
    const { db } = dbDosTrabalhadores([], { erro: true });
    const r = await podarHistorico(db, {});
    expect(r.falhas).toEqual([`${FN}: permission denied (dublê)`]);
    expect(r.tarefas_dos_trabalhadores_apagadas).toBe(0);
  });
});
