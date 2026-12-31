import { describe, expect, it, vi } from "vitest";

import { CONVERSAS_NOVAS } from "@/lib/agent-engine/pacing/defaults";
import { CHANNEL_CAPABILITIES } from "@/lib/channels/capabilities";

import {
  JANELA_DA_HORA_MS,
  JANELA_DO_DIA_MS,
  avaliarRitmo,
  avaliarRitmoDaConversa,
  limitesDeConversasNovas,
  type DepsDoRitmoDeConversasNovas,
  type KnobsDoNumero,
} from "./ritmo-de-conversas-novas";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
const SESSAO = "33333333-3333-4333-8333-333333333333";
const AGORA = new Date("2026-12-12T15:00:00.000Z");

// A pergunta é da CAPACIDADE, não do nome: um provider com e um sem risco de ban.
function providerCom(risco: boolean): string {
  return Object.entries(CHANNEL_CAPABILITIES).find(([, c]) => c.banRisk === risco)![0];
}
const COM_RISCO = providerCom(true);
const SEM_RISCO = providerCom(false);

/** Número formado: o dono ligou "pular o aquecimento" (`WARMUP_PULADO`). */
const KNOBS_AQUECIDO: KnobsDoNumero = {
  conversas_novas_por_hora: null,
  conversas_novas_por_dia: null,
  number_activated_at: AGORA.toISOString(),
  warmup_daily_caps: [{ minAgeDays: 0, cap: null }],
};

/** Número sem idade declarada — o degrau conservador do motor. */
const KNOBS_AQUECENDO: KnobsDoNumero = {
  conversas_novas_por_hora: null,
  conversas_novas_por_dia: null,
  number_activated_at: null,
  warmup_daily_caps: null,
};

function deps(p: {
  provider?: string | null;
  canal?: { channelSessionId: string; provider: string | null } | null;
  knobs?: KnobsDoNumero | null;
  hora: number;
  dia: number;
}): DepsDoRitmoDeConversasNovas & {
  contar: ReturnType<typeof vi.fn>;
  lerKnobsDaConexao: ReturnType<typeof vi.fn>;
} {
  const contar = vi.fn(async (_org: string, _sessao: string, desde: Date) => {
    // A janela de 24h é a mais larga: o duplo devolve a contagem certa pela
    // distância ao `agora`, e é assim que o teste enxerga as DUAS janelas.
    return desde.getTime() <= AGORA.getTime() - JANELA_DO_DIA_MS ? p.dia : p.hora;
  });
  const lerKnobsDaConexao = vi.fn(async () => p.knobs ?? null);
  return {
    lerCanalDaConversa: vi.fn(async () =>
      p.canal === undefined
        ? { channelSessionId: SESSAO, provider: p.provider ?? COM_RISCO }
        : p.canal,
    ),
    lerKnobsDaConexao,
    contar,
    agora: () => AGORA,
  };
}

describe("limitesDeConversasNovas — o default do repo e o override da conexão", () => {
  it("número em aquecimento: 5 por hora e 20 por dia", () => {
    expect(limitesDeConversasNovas(false)).toEqual({ porHora: 5, porDia: 20 });
  });

  it("número aquecido: 15 por hora e 60 por dia", () => {
    expect(limitesDeConversasNovas(true)).toEqual({ porHora: 15, porDia: 60 });
  });

  it("o override da conexão vence o default, campo a campo", () => {
    expect(
      limitesDeConversasNovas(true, { conversas_novas_por_hora: 3, conversas_novas_por_dia: null }),
    ).toEqual({ porHora: 3, porDia: 60 });
  });

  it("override inválido cai no default — lixo no banco não derruba a tela", () => {
    expect(
      limitesDeConversasNovas(false, {
        conversas_novas_por_hora: 0,
        conversas_novas_por_dia: -4,
      }),
    ).toEqual({ porHora: 5, porDia: 20 });
  });
});

describe("avaliarRitmo — o limiar de 80%, sem recusa nenhuma", () => {
  const limites = { porHora: 5, porDia: 20 };

  it("abaixo do limiar fica em silêncio", () => {
    const r = avaliarRitmo({ contagem: { hora: 3, dia: 3 }, limites, aquecido: false });
    expect(r.nivel).toBe("ok");
    expect(r.janela).toBeNull();
  });

  it("a 80% da hora acende a faixa", () => {
    const r = avaliarRitmo({ contagem: { hora: 4, dia: 4 }, limites, aquecido: false });
    expect(r.nivel).toBe("atencao");
    expect(r.janela).toBe("hora");
  });

  it("a 80% do dia acende a faixa mesmo com a hora folgada", () => {
    const r = avaliarRitmo({ contagem: { hora: 1, dia: 16 }, limites, aquecido: false });
    expect(r.nivel).toBe("atencao");
    expect(r.janela).toBe("dia");
  });

  it("quando as DUAS janelas passam, a hora é a contada — é o sinal mais cedo", () => {
    const r = avaliarRitmo({ contagem: { hora: 9, dia: 19 }, limites, aquecido: false });
    expect(r.janela).toBe("hora");
  });

  it("acima do limite é o MESMO nível `atencao`: não existe nível de recusa", () => {
    // O caso medido na issue: 29 numa hora e 81 num dia, num número aquecido.
    const r = avaliarRitmo({
      contagem: { hora: 29, dia: 81 },
      limites: CONVERSAS_NOVAS.aquecido,
      aquecido: true,
    });
    expect(r.nivel).toBe("atencao");
    expect(r.janela).toBe("hora");
    // O contrato não tem "bloqueado" — se um dia tiver, este caso reprova.
    expect(Object.keys(r).sort()).toEqual(
      ["aquecido", "contagem", "janela", "limites", "nivel"].sort(),
    );
  });
});

describe("avaliarRitmoDaConversa — quem conta, por qual número", () => {
  it("conta as duas janelas na conexão da conversa", async () => {
    const d = deps({ knobs: KNOBS_AQUECIDO, hora: 2, dia: 7 });
    const r = await avaliarRitmoDaConversa(d, { organizationId: ORG, conversationId: CONVERSA });
    expect(r?.contagem).toEqual({ hora: 2, dia: 7 });
    expect(d.lerKnobsDaConexao).toHaveBeenCalledWith(ORG, SESSAO);
    expect(d.contar).toHaveBeenCalledTimes(2);
    const janelas = d.contar.mock.calls.map((c) => (c[2] as Date).getTime());
    expect(janelas).toContain(AGORA.getTime() - JANELA_DA_HORA_MS);
    expect(janelas).toContain(AGORA.getTime() - JANELA_DO_DIA_MS);
    expect(d.contar.mock.calls.every((c) => c[0] === ORG && c[1] === SESSAO)).toBe(true);
  });

  it("canal SEM risco de ban não conta e não avisa", async () => {
    const d = deps({ provider: SEM_RISCO, knobs: KNOBS_AQUECIDO, hora: 99, dia: 999 });
    await expect(
      avaliarRitmoDaConversa(d, { organizationId: ORG, conversationId: CONVERSA }),
    ).resolves.toBeNull();
    expect(d.contar).not.toHaveBeenCalled();
  });

  it("conversa que não é desta organização devolve null (quem responde é a rota)", async () => {
    const d = deps({ canal: null, knobs: KNOBS_AQUECIDO, hora: 9, dia: 9 });
    await expect(
      avaliarRitmoDaConversa(d, { organizationId: ORG, conversationId: CONVERSA }),
    ).resolves.toBeNull();
    expect(d.contar).not.toHaveBeenCalled();
  });

  it("número sem idade declarada usa o degrau conservador (5/h, 20/dia)", async () => {
    const d = deps({ knobs: KNOBS_AQUECENDO, hora: 4, dia: 4 });
    const r = await avaliarRitmoDaConversa(d, { organizationId: ORG, conversationId: CONVERSA });
    expect(r?.aquecido).toBe(false);
    expect(r?.limites).toEqual({ porHora: 5, porDia: 20 });
    expect(r?.nivel).toBe("atencao");
  });

  it("o 29 numa hora da issue acende num número aquecido", async () => {
    const d = deps({ knobs: KNOBS_AQUECIDO, hora: 29, dia: 29 });
    const r = await avaliarRitmoDaConversa(d, { organizationId: ORG, conversationId: CONVERSA });
    expect(r?.nivel).toBe("atencao");
    expect(r?.janela).toBe("hora");
  });
});
