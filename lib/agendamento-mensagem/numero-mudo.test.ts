// @vitest-environment node
/**
 * Número mudo (#5358): sessão WORKING com envios aceitos e nunca confirmados.
 *
 * O que estes testes fixam, e por quê:
 *  - o sinal é o `ack` (0/nulo) DEPOIS do prazo, não "sent sem delivered":
 *    `ack 1` com o aparelho do cliente desligado é normal e não pode virar alarme;
 *  - o aviso sai UMA vez por episódio (sem spam a cada rodada do cron);
 *  - ⭐ o episódio TERMINA: presos antigos + confirmação nova = não mudo, e o
 *    aviso aberto fecha. Também termina por reconexão (mudança de status) e pelo
 *    teto da janela — sem isso, 21 presos de 24 h antes mantinham o número
 *    "mudo" para sempre (medido pelo mantenedor no #5405);
 *  - o diagnóstico só vale onde o canal confirma entrega POR MENSAGEM
 *    (`confirmaAckPorMensagem`): em canal oficial o `ack` nunca é atualizado, e
 *    sem a capability toda conexão oficial em uso normal ficaria "muda";
 *  - nada reinicia sozinho: a avaliação só lê e escreve o item da Central.
 *
 * Qual envio conta e onde o episódio começa NÃO se testa aqui: essa conta mora
 * em `lib/channels/sinal-do-envio-sem-ack.test.ts` — a régua única que o
 * reinício da sessão travada (#5660) também usa. Aqui se testa a DECISÃO deste
 * consumidor sobre ela.
 */
import { describe, expect, it } from "vitest";

import {
  avaliarSaudeDoNumero,
  decidirAvisoDoNumero,
  diagnosticarNumeroMudo,
  NUMERO_MUDO,
  NUMERO_MUDO_REF_KIND,
  textoDoNumeroMudo,
} from "@/lib/agendamento-mensagem/sessao-do-contato";
import {
  canalConfirmaAckPorMensagem,
  PROVIDERS_DE_MENSAGEM,
} from "@/lib/channels/capabilities";
import type { EnvioNoSinal } from "@/lib/channels/sinal-do-envio-sem-ack";

const AGORA = new Date("2026-11-27T12:00:00.000Z");

// Os dois lados da capability derivados da matriz: nomear um canal aqui seria
// justamente o que o invariante 1 da doutrina proíbe fora de `lib/channels/`.
const CANAL_COM_ACK = PROVIDERS_DE_MENSAGEM.find((p) => canalConfirmaAckPorMensagem(p)) ?? null;
const CANAL_SEM_ACK = PROVIDERS_DE_MENSAGEM.find((p) => !canalConfirmaAckPorMensagem(p)) ?? null;
const minutosAtras = (m: number) => new Date(AGORA.getTime() - m * 60_000).toISOString();

function envio(ack: number | null, minutos: number, status = "sent"): EnvioNoSinal {
  return { status, ack, created_at: minutosAtras(minutos) };
}

describe("diagnosticarNumeroMudo", () => {
  it("sessão WORKING com 5 envios sem ack mais velhos que o prazo está muda", () => {
    const envios = [envio(0, 25), envio(0, 40), envio(null, 61), envio(0, 120), envio(0, 300)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(true);
    expect(d.presos).toBe(5);
    // "desde" é o mais antigo: 300 minutos antes de AGORA.
    expect(d.desde).toBe(minutosAtras(300));
  });

  it("ack 1 (chegou ao servidor do WhatsApp) NÃO é envio preso: sem falso positivo", () => {
    const envios = [envio(1, 30), envio(1, 60), envio(1, 120), envio(1, 240), envio(1, 300)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(false);
    expect(d.presos).toBe(0);
    expect(d.desde).toBeNull();
  });

  it("envios dentro do prazo ainda podem ser lentidão normal: não está mudo", () => {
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

  it("recusa do canal (`failed`) nunca conta como preso", () => {
    const envios = [envio(null, 30, "failed"), envio(null, 40, "failed"), envio(null, 50, "failed")];
    expect(diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA).presos).toBe(0);
  });

  // ── ⭐ O EPISÓDIO TEM FIM (o defeito que o mantenedor mediu no #5405) ──────

  it("⭐ presos antigos + confirmação nova = NÃO mudo", () => {
    // O número entregou alguma coisa 30 min atrás (ack 2). Tudo o que foi aceito
    // e nunca confirmado ANTES disso é passado: não é evidência do agora.
    const envios = [envio(0, 61), envio(0, 120), envio(0, 300), envio(2, 30)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.mudo).toBe(false);
    expect(d.presos).toBe(0);
    expect(d.desde).toBeNull();
  });

  it("⭐ só os presos POSTERIORES à última confirmação contam", () => {
    const envios = [envio(0, 300), envio(0, 200), envio(2, 120), envio(0, 90), envio(0, 60)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.presos).toBe(2);
    expect(d.desde).toBe(minutosAtras(90));
    expect(d.mudo).toBe(false);
  });

  it("⭐ reconexão (mudança de status) abre episódio novo, mesmo sem confirmação", () => {
    const envios = [envio(0, 300), envio(0, 200), envio(0, 61), envio(0, 40), envio(0, 22)];
    // A sessão mudou de status (reconectou) 25 min atrás: só o envio de 22 min
    // veio depois dela — e é preso porque já passou do prazo de 20 min.
    const d = diagnosticarNumeroMudo(
      { status: "WORKING", last_status_change_at: minutosAtras(25) },
      envios,
      AGORA,
    );
    expect(d.presos).toBe(1);
    expect(d.desde).toBe(minutosAtras(22));
    expect(d.mudo).toBe(false);
  });

  it("⭐ 21 presos de 24 h atrás não mantêm o número mudo para sempre", () => {
    // O caso (B) do parecer: sem confirmação e sem reconexão, o teto da janela
    // encerra o episódio em vez de acusar arqueologia.
    const envios = Array.from({ length: 21 }, (_, i) => envio(0, 24 * 60 - i));
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, envios, AGORA);
    expect(d.presos).toBe(0);
    expect(d.mudo).toBe(false);
  });

  // ── ⭐ "chegou ao servidor" ≠ "não saiu": o ack 1 separa os dois ─────────

  it("⭐ envio `sent`/ack 0 que recebe ack 1 do servidor deixa de contar como preso", () => {
    // Seis envios aceitos; só o mais velho recebeu o aviso do servidor (ack 1,
    // gravado sem mudar o status — ver `handleAck`). Ele é a prova de que o
    // número CHEGOU ao WhatsApp: o episódio começa nele e o que é anterior não
    // é evidência de conexão muda.
    const comConfirmacao = [
      envio(0, 300),
      envio(0, 240),
      envio(0, 180),
      envio(0, 120),
      envio(0, 90),
      envio(1, 61),
    ];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, comConfirmacao, AGORA);
    expect(d.presos).toBe(0);
    expect(d.mudo).toBe(false);
  });

  it("⭐ o caso do incidente (nenhuma confirmação de nenhum tipo) continua mudo", () => {
    // Mesmas seis linhas, sem o ack 1: aí sim é o silêncio completo de 27/11.
    const semConfirmacao = [envio(0, 300), envio(0, 240), envio(0, 180), envio(0, 120), envio(0, 90), envio(0, 61)];
    const d = diagnosticarNumeroMudo({ status: "WORKING" }, semConfirmacao, AGORA);
    expect(d.presos).toBe(6);
    expect(d.mudo).toBe(true);
  });

  it("carimbo de status ilegível não abre nem quebra o episódio", () => {
    const envios = [envio(0, 25), envio(0, 40), envio(0, 61), envio(0, 120), envio(0, 300)];
    const d = diagnosticarNumeroMudo(
      { status: "WORKING", last_status_change_at: "não é data" },
      envios,
      AGORA,
    );
    expect(d.presos).toBe(5);
    expect(d.mudo).toBe(true);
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

  it("fala com quem opera: sem estado interno da conexão e sem código de confirmação", () => {
    const texto = textoDoNumeroMudo({ mudo: true, presos: 5, desde: minutosAtras(40) }, null, AGORA);
    const tudo = `${texto.title}\n${texto.body}`;
    expect(tudo).not.toMatch(/WORKING|ack\s*\d/i);
    expect(texto.body).toContain("não chegaram ao servidor de mensagens");
  });

  it("sai no idioma da organização, sem marcador sobrando", () => {
    const texto = textoDoNumeroMudo(
      { mudo: true, presos: 21, desde: minutosAtras(93) },
      "+55 11 99999-0000",
      AGORA,
      "es",
    );
    expect(texto.title).toBe("El número +55 11 99999-0000 parece conectado, pero los mensajes no están saliendo");
    expect(texto.body).toContain("21 envíos de este número no llegaron al servidor de mensajes");
    expect(texto.body).toContain("Reconecta una vez en Conexiones");
    expect(`${texto.title}${texto.body}`).not.toMatch(/\{[a-z]+\}/);
  });
});

type SessaoFalsa = {
  status: string;
  phone_number: string | null;
  provider: string | null;
  last_status_change_at: string | null;
};

type Estado = {
  sessao: SessaoFalsa | null;
  mensagens: Array<{ status: string; ack: number | null; created_at: string }>;
  avisoAberto: boolean;
  inseridos: Array<Record<string, unknown>>;
  tabelasEscritas: string[];
  tabelasLidas: string[];
};

function estado(parcial: Partial<Estado> = {}): Estado {
  return {
    sessao: {
      status: "WORKING",
      phone_number: "+55 11 99999-0000",
      provider: CANAL_COM_ACK,
      last_status_change_at: null,
    },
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
    // Operador junto do filtro: a rota precisa ler o EPISÓDIO (`created_at >=
    // corte`), e um `<=` no lugar disso leria justamente a arqueologia.
    const filtros: Array<[string, string, unknown]> = [];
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
        // O dublê aplica TODOS os filtros que o Postgres aplicaria sobre as
        // colunas que as linhas carregam: `status` (eq e in) e `created_at`
        // (gte/lte). Sem o filtro de status o caso "presos antigos + confirmação
        // nova" passava por dois motivos (a linha `delivered` entrava mesmo com
        // a consulta errada) e o defeito da #5405 não tinha prova.
        const linhas = e.mensagens.filter((m) =>
          filtros.every(([coluna, operador, valorFiltro]) => {
            if (coluna === "created_at") {
              const carimbo = valorFiltro as string;
              return operador === "gte" ? m.created_at >= carimbo : m.created_at <= carimbo;
            }
            if (coluna === "status") {
              if (operador === "eq") return m.status === valorFiltro;
              if (operador === "in") return (valorFiltro as string[]).includes(m.status);
            }
            // `organization_id`, `channel_session_id` e `direction` são o mesmo
            // valor em todas as linhas do cenário: filtrá-los não separa nada.
            return true;
          }),
        );
        return { data: linhas, error: null };
      }
      return { data: e.avisoAberto ? { id: "item-1" } : null, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => {
        filtros.push([c, "eq", v]);
        return q;
      },
      gte: (c: string, v: unknown) => {
        filtros.push([c, "gte", v]);
        return q;
      },
      in: (c: string, v: unknown[]) => {
        filtros.push([c, "in", v]);
        return q;
      },
      lte: (c: string, v: unknown) => {
        filtros.push([c, "lte", v]);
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
      mensagens: [25, 40, 61, 120, 300].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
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
      mensagens: [30, 45, 70, 120, 300].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.aviso).toBe("manter");
    expect(e.inseridos).toHaveLength(0);
  });

  it("com ack normal (1..3) não abre nada e fecha o episódio anterior", async () => {
    const e = estado({
      avisoAberto: true,
      mensagens: [30, 45, 70, 120, 300].map((m) => ({ status: "sent", ack: 1, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.aviso).toBe("fechar");
    expect(e.inseridos).toHaveLength(0);
    expect(e.tabelasEscritas).toContain("agent_inbox_items");
  });

  it("⭐ presos antigos + confirmação nova = não mudo E fecha o aviso", async () => {
    // Cinco envios aceitos e nunca confirmados, todos mais velhos; sete
    // entregas reais mais novas (`delivered`/`read`, o status que o ingest
    // grava no ack 2/3). Só a leitura que enxerga os três status acha essas
    // sete — e é a confirmação mais nova que encerra o episódio. O dublê
    // aplica o filtro de `status`, então a consulta antiga (`.eq("status",
    // "sent")`) deixa de ver as entregas e este caso fica vermelho.
    const e = estado({
      avisoAberto: true,
      mensagens: [
        { status: "sent", ack: 0, created_at: minutosAtras(300) },
        { status: "sent", ack: 0, created_at: minutosAtras(240) },
        { status: "sent", ack: 0, created_at: minutosAtras(180) },
        { status: "sent", ack: 0, created_at: minutosAtras(120) },
        { status: "sent", ack: 0, created_at: minutosAtras(90) },
        { status: "delivered", ack: 2, created_at: minutosAtras(70) },
        { status: "read", ack: 3, created_at: minutosAtras(55) },
        { status: "delivered", ack: 2, created_at: minutosAtras(45) },
        { status: "read", ack: 3, created_at: minutosAtras(35) },
        { status: "delivered", ack: 2, created_at: minutosAtras(25) },
        { status: "read", ack: 3, created_at: minutosAtras(18) },
        { status: "delivered", ack: 2, created_at: minutosAtras(9) },
      ],
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.diagnostico.presos).toBe(0);
    expect(r.aviso).toBe("fechar");
    expect(e.inseridos).toHaveLength(0);
    expect(e.tabelasEscritas).toContain("agent_inbox_items");
  });

  // ── Capability: canal que não confirma entrega por mensagem não tem o sinal ──

  it("⭐ canal que não confirma ack por mensagem não é diagnosticado (o `ack` nunca é gravado)", async () => {
    const e = estado({
      sessao: {
        status: "WORKING",
        phone_number: "+55 11 99999-0000",
        provider: CANAL_SEM_ACK,
        last_status_change_at: null,
      },
      mensagens: [25, 40, 61, 120, 300].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.aviso).toBe("nada");
    // Nem chega a ler as mensagens: não há sinal a medir.
    expect(e.tabelasLidas).not.toContain("messages");
    expect(e.inseridos).toHaveLength(0);
  });

  it("⭐ conexão trocada por canal oficial fecha o aviso aberto (a evidência deixou de existir)", async () => {
    const e = estado({
      sessao: {
        status: "WORKING",
        phone_number: "+55 11 99999-0000",
        provider: CANAL_SEM_ACK,
        last_status_change_at: null,
      },
      avisoAberto: true,
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.aviso).toBe("fechar");
    expect(e.tabelasEscritas).toContain("agent_inbox_items");
  });

  it("provider desconhecido não vira alarme (capability falha fechada)", async () => {
    const e = estado({
      sessao: {
        status: "WORKING",
        phone_number: null,
        provider: "desconhecido",
        last_status_change_at: null,
      },
      mensagens: [25, 40, 61, 120, 300].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
    });
    const r = await avaliarSaudeDoNumero(cliente(e) as never, "org-1", "sessao-1", { agora: AGORA });
    expect(r.diagnostico.mudo).toBe(false);
    expect(r.aviso).toBe("nada");
  });

  it("não reinicia nada: a avaliação nunca escreve em channel_sessions", async () => {
    const e = estado({
      mensagens: [30, 45, 70, 120, 300].map((m) => ({ status: "sent", ack: 0, created_at: minutosAtras(m) })),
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

describe("os ajustes deste consumidor", () => {
  it("o teto do episódio é maior que o prazo do ack (senão nada se acumula)", () => {
    expect(NUMERO_MUDO.janelaMinutos).toBeGreaterThan(NUMERO_MUDO.prazoDoAckMinutos);
    expect(NUMERO_MUDO.enviosPresos).toBeGreaterThan(1);
  });

  it("a matriz tem os DOIS lados da capability (senão os casos acima testariam `null`)", () => {
    expect(CANAL_COM_ACK).not.toBeNull();
    expect(CANAL_SEM_ACK).not.toBeNull();
    expect(CANAL_COM_ACK).not.toBe(CANAL_SEM_ACK);
  });
});