// @vitest-environment node
/**
 * Número mudo (#5358): sessão WORKING com envios aceitos e nunca confirmados.
 *
 * O que estes testes fixam, e por quê:
 *  - o sinal é o `ack` (0/nulo), não "sent sem delivered": `ack 1` com o
 *    aparelho do cliente desligado é normal e não pode virar alarme;
 *  - o aviso sai UMA vez por episódio (sem spam a cada rodada do cron);
 *  - nada reinicia sozinho: a avaliação só lê e escreve o item da Central.
 */
import { describe, expect, it } from "vitest";

import {
  avaliarSaudeDoNumero,
  decidirAvisoDoNumero,
  diagnosticarNumeroMudo,
  NUMERO_MUDO_REF_KIND,
  semConfirmacao,
  textoDoNumeroMudo,
  type EnvioDaSessao,
} from "@/lib/agendamento-mensagem/sessao-do-contato";

const AGORA = new Date("2026-11-27T12:00:00.000Z");
const minutosAtras = (m: number) => new Date(AGORA.getTime() - m * 60_000).toISOString();

function envio(ack: number | null, minutos: number, status = "sent"): EnvioDaSessao {
  return { status, ack, criado_em: minutosAtras(minutos) };
}

describe("diagnosticarNumeroMudo", () => {
  it("sessão WORKING com 5 envios ack 0 mais velhos que a janela está muda", () => {
    const envios = [envio(0, 25), envio(0, 40), envio(null, 61), envio(0, 300), envio(0, 400)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(true);
    expect(d.presos).toBe(5);
    // "desde" é o mais antigo: 400 minutos antes de AGORA.
    expect(d.desde).toBe(minutosAtras(400));
  });

  it("ack 1 (chegou ao servidor do WhatsApp) NÃO é envio preso: sem falso positivo", () => {
    const envios = [envio(1, 30), envio(1, 60), envio(1, 120), envio(1, 240), envio(1, 480)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(false);
    expect(d.presos).toBe(0);
    expect(d.desde).toBeNull();
  });

  it("envios dentro da janela ainda podem ser lentidão normal: não está mudo", () => {
    const envios = [envio(0, 2), envio(0, 5), envio(0, 9), envio(0, 12), envio(null, 19)];
    expect(diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA).mudo).toBe(false);
  });

  it("abaixo do limite de envios presos não avisa", () => {
    const envios = [envio(0, 30), envio(0, 40), envio(0, 50), envio(0, 60)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(false);
    expect(d.presos).toBe(4);
  });

  it("sessão fora de WORKING não é mudo (é queda, e o watchdog cobre)", () => {
    const envios = [envio(0, 30), envio(0, 40), envio(0, 50), envio(0, 60), envio(0, 70)];
    expect(diagnosticarNumeroMudo({ status: "STOPPED" }, envios, AGORA).mudo).toBe(false);
    expect(diagnosticarNumeroMudo({ status: "FAILED" }, envios, AGORA).mudo).toBe(false);
  });

  it("falha e ack negativo nunca contam como presos", () => {
    expect(semConfirmacao({ status: "failed", ack: null, criado_em: minutosAtras(40) })).toBe(false);
    expect(semConfirmacao({ status: "sent", ack: -1, criado_em: minutosAtras(40) })).toBe(false);
  });
});

describe("decidirAvisoDoNumero", () => {
  const mudo = { mudo: true, presos: 6, desde: minutosAtras(45) };
  const sao = { mudo: false, presos: 0, desde: null };

  it("abre quando está mudo e não há item aberto", () => {
    expect(decidirAvisoDoNumero({ diagnostico: mudo, avisoAberto: false })).toBe("abrir");
  });

  it("mantém quando o item do episódio já está aberto (aviso único)", () => {
    expect(decidirAvisoDoNumero({ diagnostico: mudo, avisoAberto: true })).toBe("manter");
  });

  it("fecha o item quando o número voltou a entregar", () => {
    expect(decidirAvisoDoNumero({ diagnostico: sao, avisoAberto: true })).toBe("fechar");
  });

  it("sem mudo e sem item, nada a fazer", () => {
    expect(decidirAvisoDoNumero({ diagnostico: sao, avisoAberto: false })).toBe("nada");
  });
});

describe("textoDoNumeroMudo", () => {
  it("diz o número, o desde e manda reconectar uma vez — nunca promete restart automático", () => {
    const texto = textoDoNumeroMudo(
      { mudo: true, presos: 21, desde: minutosAtras(93) },
      "+55 11 99999-0000",
      AGORA,
    );
    expect(texto.title).toContain("+55 11 99999-0000");
    expect(texto.title).toContain("não estão saindo");
    expect(texto.body).toContain("21 envios");
    expect(texto.body).toContain("Reconecte uma vez");
    expect(texto.body).not.toContain("reiniciada automaticamente");
  });
});

type Estado = {
  sessao: { status: string; phone_number: string | null } | null;
  mensagens: Array<{ status: string; ack: number | null; created_at: string }>;
  avisoAberto: boolean;
  inseridos: Array<Record<string, unknown>>;
  tabelasEscritas: string[];
  tabelasLidas: string[];
};

function estado(parcial: Partial<Estado> = {}): Estado {
  return {
    sessao: { status: "WORKING", phone_number: "+55 11 99999-0000" },
    mensagens: [],
    avisoAberto: false,
    inseridos: [],
    tabelasEscritas: [],
    tabelasLidas: [],
    ...parcial,
  };
}

/** Cliente mínimo: só as cadeias que `avaliarSaudeDoNumero` usa. */
function cliente(e: Estado) {
  const consulta = (tabela: string, operacao: "select" | "insert" | "update", valor?: unknown) => {
    const filtros: Array<[string, unknown]> = [];
    if (operacao === "select") e.tabelasLidas.push(tabela);
    const resolver = () => {
      if (operacao !== "select") {
        e.tabelasEscritas.push(tabela);
        if (operacao === "insert") e.inseridos.push(valor as Record<string, unknown>);
        return { data: null, error: null };
      }
      if (tabela === "channel_sessions") {
        return { data: e.sessao, error: e.sessao ? null : { message: "sem sessao" } };
      }
      if (tabela === "messages") {
        const corte = filtros.find(([c]) => c === "created_at")?.[1] as string | undefined;
        const linhas = corte ? e.mensagens.filter((m) => m.created_at <= corte) : e.mensagens;
        return { data: linhas, error: null };
      }
      return { data: e.avisoAberto ? { id: "item-1" } : null, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => {
        filtros.push([c, v]);
        return q;
      },
      gte: (c: string, v: unknown) => {
        filtros.push([c, v]);
        return q;
      },
      lte: (c: string, v: unknown) => {
        filtros.push([c, v]);
        return q;
      },
      order: () => q,
      limit: () => q,
      maybeSingle: async () => resolver(),
      then: (res: (v: unknown) => unknown) => Promise.resolve(resolver()).then(res),
    };
    return q;
  };
  return {
    from: (tabela: string) => ({
      select: () => consulta(tabela, "select"),
      insert: (valor: Record<string, unknown>) => consulta(tabela, "insert", valor),
      update: (valor: Record<string, unknown>) => consulta(tabela, "update", valor),
    }),
  };
}

describe("avaliarSaudeDoNumero", () => {
  it("abre UM item da Central com ref_kind próprio quando o número está mudo", async () => {
    const e = estado({
      mensagens: [25, 40, 61, 300, 400].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(true);
    expect(r.aviso).toBe("abrir");
    expect(e.inseridos).toHaveLength(1);
    const inserido = e.inseridos[0];
    if (!inserido) throw new Error("esperava o item da Central inserido (nada foi gravado)");
    expect(inserido.ref_kind).toBe(NUMERO_MUDO_REF_KIND);
    expect(inserido.ref_id).toBe("sessao-1");
    expect(inserido.severity).toBe("warn");
  });

  it("rodada seguinte não repete o aviso (um por episódio)", async () => {
    const e = estado({
      avisoAberto: true,
      mensagens: [30, 45, 70, 200, 350].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.aviso).toBe("manter");
    expect(e.inseridos).toHaveLength(0);
  });

  it("com ack normal (1..3) não abre nada e fecha o episódio anterior", async () => {
    const e = estado({
      avisoAberto: true,
      mensagens: [30, 45, 70, 200, 350].map((m) => ({ status: "sent", ack: 1, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.aviso).toBe("fechar");
    expect(e.inseridos).toHaveLength(0);
    expect(e.tabelasEscritas).toContain("agent_inbox_items");
  });

  it("não reinicia nada: a avaliação nunca escreve em channel_sessions", async () => {
    const e = estado({
      mensagens: [30, 45, 70, 200, 350].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(e.tabelasEscritas).not.toContain("channel_sessions");
    // Só o item da Central é escrito: nenhum restart, nenhum logout, sem timer.
    expect([...new Set(e.tabelasEscritas)]).toEqual(["agent_inbox_items"]);
  });

  it("leitura que falhou não vira alarme", async () => {
    const e = estado({ sessao: null });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.aviso).toBe("nada");
    expect(e.inseridos).toHaveLength(0);
  });
});
