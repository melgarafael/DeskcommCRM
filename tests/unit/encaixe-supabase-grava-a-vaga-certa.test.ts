/**
 * A PORTA DO SUPABASE — o que é decidido nela, sem banco.
 *
 * A gravação da vaga é `fn_lista_de_espera_ofertar`, provada em Postgres em
 * `tests/invariants/lista-de-espera-encaixe.test.ts`. Aqui fica o que é TypeScript
 * puro: a leitura das janelas falha fechada, e pedir encaixe duas vezes não duplica
 * a pessoa na fila.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMessageHandler = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler }));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: vi.fn(async () => null) }));
vi.mock("@/lib/automation/throttle", () => ({ espacarEnvio: vi.fn(async () => undefined) }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: vi.fn(async () => ({ conversation_id: "conversa-1" })),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: vi.fn(async () => ({
    decide: async () => ({ liberado: true }),
    registraEnvio: async () => undefined,
  })),
}));

import { decideEncaixe } from "@/lib/agenda/lista-de-espera";
import { oferecerVagaQueAbriu, type PortaDoEncaixe } from "@/lib/agenda/encaixe";
import { inscreverNaEspera, lerJanelas, portaSupabase } from "@/lib/agenda/encaixe-supabase";
import { ApiError } from "@/lib/api/types";

describe("as janelas da inscrição falham fechado", () => {
  it("lista vazia é qualquer horário", () => {
    expect(lerJanelas([])).toEqual([]);
  });

  it("janela válida passa", () => {
    const janela = { dow: 2, start: "09:00", end: "12:00" };
    expect(lerJanelas([janela])).toEqual([janela]);
  });

  it.each([
    ["chaves erradas", [{ dia: 2, de: "09:00", ate: "12:00" }]],
    ["uma boa e uma ruim", [{ dow: 2, start: "09:00", end: "12:00" }, { dow: 9, start: "x", end: "y" }]],
    ["hora que não é hora", [{ dow: 2, start: "25:00", end: "26:00" }]],
    ["início depois do fim", [{ dow: 2, start: "12:00", end: "09:00" }]],
    ["não é lista", { dow: 2 }],
  ])("%s não vira qualquer horário", (_caso, bruto) => {
    expect(lerJanelas(bruto)).toBeNull();
  });

  it("controle positivo: lista vazia casa num domingo de madrugada, por isso o `null` importa", () => {
    const inicio = new Date("2026-11-08T05:00:00.000Z");
    const decisao = decideEncaixe(
      {
        appointmentId: "v",
        startsAt: inicio,
        endsAt: new Date(inicio.getTime() + 3_600_000),
        ownerUserId: null,
        timeZone: "America/Sao_Paulo",
      },
      { eventTypeId: "t", nome: "T", duracaoMinutos: 60, avisoMinimoMinutos: 0 },
      {
        id: "i",
        contactId: "c",
        eventTypeId: "t",
        ownerUserId: null,
        janelas: lerJanelas([]) ?? [],
        antecedenciaMinimaHoras: 0,
        validoAte: null,
        urgencia: 0,
        createdAt: new Date(0),
      },
      new Date("2026-11-07T05:00:00.000Z"),
    );
    expect(decisao).toEqual({ cabe: true });
  });
});

describe("pedir encaixe", () => {
  const pedido = {
    organizationId: "org-1",
    contactId: "contato-a",
    eventTypeId: "limpeza",
    consentimentoEm: new Date("2026-11-06T10:00:00.000Z"),
    consentimentoOrigem: "tela" as const,
    createdByKind: "user" as const,
  };

  /** O índice único parcial é do banco; aqui basta o que ele devolve. */
  function dublê() {
    const linhas: Array<Record<string, unknown>> = [];
    const leitura = {
      eq: () => leitura,
      in: () => leitura,
      maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
    };
    return {
      linhas,
      from: () => ({
        insert: (linha: Record<string, unknown>) => ({
          select: () => ({
            maybeSingle: async () => {
              if (linhas.length > 0) return { data: null, error: { code: "23505", message: "duplicada" } };
              linhas.push({ ...linha, id: "espera-1" });
              return { data: linhas[0], error: null };
            },
          }),
        }),
        select: () => leitura,
      }),
    };
  }

  it("grava o consentimento junto da inscrição", async () => {
    const db = dublê();
    const r = await inscreverNaEspera(db as never, pedido);
    expect(r).toMatchObject({ inscrito: true, jaEstava: false });
    expect(db.linhas[0]).toMatchObject({
      consentimento_em: "2026-11-06T10:00:00.000Z",
      consentimento_origem: "tela",
    });
  });

  it("pedir de novo devolve a MESMA inscrição, sem duplicar a pessoa", async () => {
    const db = dublê();
    await inscreverNaEspera(db as never, pedido);
    const segunda = await inscreverNaEspera(db as never, pedido);
    expect(segunda).toEqual({ inscrito: true, esperaId: "espera-1", jaEstava: true });
    expect(db.linhas).toHaveLength(1);
  });
});

/**
 * #7583: no número oficial, quem não escreveu nas últimas 24 h não recebe o
 * convite. A vaga era segurada para essa pessoa até o prazo da oferta.
 */
describe("o convite e a janela de 24 h do canal oficial", () => {
  const INICIO = new Date("2026-11-10T12:00:00.000Z");
  const AGORA = new Date("2026-11-09T12:00:00.000Z");
  const recente = () => new Date(Date.now() - 3_600_000).toISOString();
  const antiga = () => new Date(Date.now() - 30 * 3_600_000).toISOString();

  /** Uma conversa por contato: o id dela é `conversa-<contato>`. */
  function banco(provider: string, ultimas: Record<string, string | null>) {
    return {
      from(tabela: string) {
        const filtros: Record<string, unknown> = {};
        const conversa = () => {
          const contato = String(filtros.contact_id ?? String(filtros.id).replace("conversa-", ""));
          return { id: `conversa-${contato}`, channel_session_id: "sessao-1", last_inbound_at: ultimas[contato] ?? null };
        };
        const q: Record<string, unknown> = {};
        for (const m of ["select", "not", "order", "limit"]) q[m] = () => q;
        q.eq = (coluna: string, valor: unknown) => ((filtros[coluna] = valor), q);
        q.maybeSingle = async () => ({
          data:
            tabela === "contacts"
              ? { id: filtros.id, is_blocked: false, is_anonymized: false, is_personal: false, phone_number: "+5531999998888", consent: null }
              : tabela === "channel_sessions"
                ? { provider }
                : conversa(),
          error: null,
        });
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [conversa()], error: null }).then(ok);
        return q;
      },
    } as never;
  }

  function cenario(provider: string, ultimas: Record<string, string | null>) {
    const ofertar = vi.fn(async (_pedido: { esperaId: string }) => ({ ok: true as const, compromissoId: "segurado-1" }));
    const soltar = vi.fn(async () => undefined);
    const situar = vi.fn(async () => undefined);
    const porta = {
      ...portaSupabase(banco(provider, ultimas)),
      config: async () => ({ ativa: true, prazo_maximo_minutos: 90, margem_antes_minutos: 10, prazo_minimo_minutos: 20 }),
      vaga: async () => ({
        appointmentId: "vaga-1",
        startsAt: INICIO,
        endsAt: new Date(INICIO.getTime() + 3_600_000),
        ownerUserId: null,
        timeZone: "America/Sao_Paulo",
      }),
      fila: async () =>
        Object.keys(ultimas).map((contato, i) => ({
          id: `espera-${contato}`,
          contactId: contato,
          eventTypeId: "limpeza",
          ownerUserId: null,
          janelas: [],
          antecedenciaMinimaHoras: 0,
          validoAte: null,
          urgencia: 0,
          createdAt: new Date(i),
        })),
      servico: async () => ({ eventTypeId: "limpeza", nome: "Limpeza", duracaoMinutos: 60, avisoMinimoMinutos: 0 }),
      ofertar,
      soltar,
      situar,
    } as unknown as PortaDoEncaixe;
    const oferecer = () => oferecerVagaQueAbriu(porta, { organizationId: "org-1", appointmentId: "vaga-1", agora: AGORA });
    return { oferecer, ofertar, soltar, situar };
  }

  beforeEach(() => {
    sendMessageHandler.mockReset();
    sendMessageHandler.mockResolvedValue({ id: "m-1", status: "sent" });
  });

  it("quem está fora da janela não segura a vaga: ela vai para o próximo da fila", async () => {
    const c = cenario("meta_cloud", { ana: antiga(), bia: null, caio: recente() });
    expect(await c.oferecer()).toMatchObject({ ofertada: true, contatoId: "caio" });
    expect(c.ofertar.mock.calls.map(([p]) => p.esperaId)).toEqual(["espera-caio"]);
    expect(sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("ninguém na janela: a vaga continua livre", async () => {
    const c = cenario("meta_cloud", { ana: antiga() });
    expect(await c.oferecer()).toEqual({ ofertada: false, motivo: "sem_candidato" });
    expect(c.ofertar).not.toHaveBeenCalled();
  });

  it("por QR, quem nunca escreveu continua sendo chamado", async () => {
    const c = cenario("waha", { ana: null });
    expect(await c.oferecer()).toMatchObject({ ofertada: true, contatoId: "ana" });
  });

  it("a janela fecha entre a conferência e o envio: a vaga é solta na hora", async () => {
    sendMessageHandler.mockRejectedValue(new ApiError(422, "janela_fechada", undefined, "req", "fechada"));
    const c = cenario("meta_cloud", { ana: recente() });
    expect(await c.oferecer()).toMatchObject({ ofertada: false });
    expect(c.soltar).toHaveBeenCalledWith("org-1", "segurado-1", expect.any(String));
    expect(c.situar).toHaveBeenCalledWith("org-1", "espera-ana", "waiting");
  });
});
