/**
 * O stream do chat no site entrega as respostas por PUSH — e cai no fallback quando o canal não
 * conecta (issue #5375).
 *
 * O defeito que estes testes guardam: o stream lia o banco a cada 2 s por janela aberta (~30
 * consultas por minuto por visitante). Aqui o relógio é o de verdade e a duração é curta: o que
 * se mede é a CONTAGEM de leituras, não o tempo.
 *
 * Os dois lados:
 *  - push: o canal só ACORDA o stream; a saída sai da leitura do banco que o sinal dispara (uma
 *    na recuperação da conexão, mais uma por sinal, com rajadas agrupadas);
 *  - fallback: sem canal, a saída sai pela leitura periódica, e o stream avisa `: modo=fallback`.
 *
 * O que vai na tela vem SEMPRE do banco: um broadcast com texto no payload não vira mensagem.
 */
import { describe, expect, it } from "vitest";

import { abrirFluxoDeEventos, lerSaidasNovas } from "@/lib/channels/webchat/eventos";
import { canalAoVivo, publicarSaida, topicoDoVisitante } from "@/lib/channels/webchat/saidas-ao-vivo";

const ORG = "22222222-2222-4222-8222-222222222222";
const CS = "11111111-1111-4111-8111-111111111111";
const VIS = "44444444-4444-4444-8444-444444444444";
const CONV = "55555555-5555-4555-8555-555555555555";

/** Saída `sent` que o dublê devolve na leitura do banco. */
const SAIDA = { id: "saida-1", texto: "oi", em: "2026-11-20T12:00:00.000Z" };

interface Duble {
  leituras: number;
  entregues: Array<{ id: string; conversationId: string }>;
  /** Quantas leituras de `messages` ainda respondem vazio antes de devolver a saída `sent`. */
  vaziasAntesDaSaida: number;
  /** O `status` com que a saída volta do banco. Padrão: `sent`. */
  statusDaSaida?: "sent" | "delivered";
  /** Os filtros `or(...)` que a leitura de `messages` usou, na ordem. */
  filtrosOr?: string[];
}

function adminDeTeste(d: Duble) {
  const consulta = (tabela: string, atualizando = false) => {
    const c = {
      select: () => c,
      update: () => consulta(tabela, true),
      eq: () => c,
      or: (filtro: string) => {
        if (tabela === "messages" && !atualizando) (d.filtrosOr ??= []).push(filtro);
        return c;
      },
      in: () => c,
      is: () => c,
      order: () => c,
      limit: () => c,
      maybeSingle: () => c,
      then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        let resultado: unknown = { data: null, error: null };
        if (tabela === "conversations") resultado = { data: [{ id: CONV }], error: null };
        if (tabela === "messages" && !atualizando) {
          d.leituras += 1;
          const devolve = d.leituras > d.vaziasAntesDaSaida;
          resultado = {
            data: devolve
              ? [{ id: SAIDA.id, body: SAIDA.texto, created_at: SAIDA.em, status: d.statusDaSaida ?? "sent" }]
              : [],
            error: null,
          };
        }
        return Promise.resolve(resultado).then(ok, erro);
      },
    };
    return c;
  };
  const cliente = {
    from: (tabela: string) => {
      const c = consulta(tabela) as unknown as {
        update: (valores: unknown) => unknown;
        eq: (coluna: string, valor: unknown) => unknown;
      };
      if (tabela === "messages") {
        c.update = (valores: unknown) => {
          const v = valores as { status?: string };
          const marcada = consulta(tabela, true) as unknown as {
            eq: (coluna: string, valor: unknown) => unknown;
          };
          // `marcarEntregue` encadeia `.eq(...).eq(...).eq(...).eq(...)`: a última casa o id.
          marcada.eq = (_coluna: string, valor: unknown) => {
            if (v.status === "delivered" && valor === SAIDA.id) {
              d.entregues.push({ id: String(valor), conversationId: CONV });
            }
            return marcada;
          };
          return marcada;
        };
      }
      return c;
    },
  };
  return cliente as never;
}

/** Canal de push de mentira: guarda quem assinou e sinaliza quando o teste manda. */
function canalDeTeste() {
  const estado: { aoSinal: (() => void) | null; assinou: boolean; cancelou: boolean } = {
    aoSinal: null,
    assinou: false,
    cancelou: false,
  };
  const canal = {
    async assinar(p: { aoSinal: () => void }) {
      estado.assinou = true;
      estado.aoSinal = p.aoSinal;
      return {
        cancelar() {
          estado.cancelou = true;
        },
      };
    },
  };
  return { canal, estado };
}

type CanalDoTeste = NonNullable<Parameters<typeof abrirFluxoDeEventos>[0]["canal"]>;

function abrir(duble: Duble, canal: CanalDoTeste | null, ms = 150, intervaloMinimoMs = 0) {
  return abrirFluxoDeEventos({
    admin: adminDeTeste(duble),
    organizationId: ORG,
    channelSessionId: CS,
    visitanteId: VIS,
    canal,
    duracaoMs: ms,
    intervaloMs: 10,
    intervaloDeSegurancaMs: 10_000,
    intervaloMinimoMs,
  });
}

function idsEntregues(texto: string): string[] {
  return texto
    .split("\n\n")
    .filter((bloco) => bloco.startsWith("event: mensagem"))
    .map((bloco) => (JSON.parse(bloco.split("\n")[1]!.slice("data: ".length)) as { id: string }).id);
}

describe("stream de eventos do chat no site: push com fallback medido", () => {
  it("com o canal de pé, o sinal acorda UMA leitura e a saída sai do banco", async () => {
    // A recuperação da conexão vem vazia: quem dispara a entrega é o SINAL.
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 1 };
    const { canal, estado } = canalDeTeste();
    const fluxo = abrir(duble, canal);

    // O sinal chega com o stream já aberto: é o caminho quente.
    await new Promise((r) => setTimeout(r, 30));
    estado.aoSinal?.();

    const texto = await new Response(fluxo).text();

    expect(texto).toContain(": modo=push");
    // A recuperação da conexão mais UMA leitura pelo sinal. Nenhuma leitura periódica.
    expect(duble.leituras).toBe(2);
    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
    expect(texto).toContain(`"texto":"${SAIDA.texto}"`);
    expect(duble.entregues.length).toBe(1);
    expect(estado.cancelou).toBe(true);
  });

  it("broadcast com texto no payload não vira mensagem: o que sai na tela vem só do banco", async () => {
    // O banco não tem nada `sent` para este visitante, em nenhuma leitura.
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: Number.POSITIVE_INFINITY };
    let aoBroadcast: ((m: { payload?: unknown }) => void) | null = null;
    const cliente = {
      channel: () => {
        const c = {
          on: (_tipo: string, _filtro: unknown, cb: (m: { payload?: unknown }) => void) => {
            aoBroadcast = cb;
            return c;
          },
          subscribe: (cb: (estado: string) => void) => {
            cb("SUBSCRIBED");
            return c;
          },
        };
        return c;
      },
      removeChannel: async () => "ok",
    };
    const fluxo = abrir(duble, canalAoVivo(cliente as never));

    await new Promise((r) => setTimeout(r, 30));
    (aoBroadcast as ((m: { payload?: unknown }) => void) | null)?.({
      payload: { id: "forjada", texto: "mensagem que o banco não tem", em: SAIDA.em },
    });

    const texto = await new Response(fluxo).text();

    expect(texto).toContain(": modo=push");
    expect(idsEntregues(texto)).toEqual([]);
    expect(texto).not.toContain("forjada");
    expect(texto).not.toContain("mensagem que o banco não tem");
    // O sinal ainda acordou a leitura: recuperação + 1.
    expect(duble.leituras).toBe(2);
  });

  it("rajada de sinais vira poucas leituras: no máximo uma por intervalo mínimo", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: Number.POSITIVE_INFINITY };
    const { canal, estado } = canalDeTeste();
    const fluxo = abrir(duble, canal, 200, 60);

    let sinais = 0;
    const rajada = (async () => {
      await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 30; i++) {
        estado.aoSinal?.();
        sinais += 1;
        await new Promise((r) => setTimeout(r, 4));
      }
    })();

    await new Response(fluxo).text();
    await rajada;

    expect(sinais).toBe(30);
    // 200 ms de janela com 60 ms entre leituras: a recuperação e no máximo 4 acordadas.
    expect(duble.leituras).toBeLessThanOrEqual(5);
  });

  it("sem canal (não conectou), o fallback entrega pela leitura periódica e o stream avisa", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 2 };
    const texto = await new Response(abrir(duble, null, 120)).text();

    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
    expect(texto).toContain(": modo=fallback");
    // O fallback lê de 10 em 10 ms: bem mais de uma leitura, e a saída sai por elas.
    expect(duble.leituras).toBeGreaterThan(3);
  });

  it("a saída que ficou `sent` antes da conexão aparece na recuperação, mesmo em push", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 0 };
    const { canal } = canalDeTeste();
    const texto = await new Response(abrir(duble, canal, 80)).text();

    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
    expect(duble.leituras).toBe(1);
  });
});

/**
 * Duas abas do mesmo visitante abrem dois streams com o mesmo token. O defeito que estes testes
 * guardam: a resposta saía só no stream que lesse primeiro (ele a marcava `delivered`), e a outra
 * aba — muitas vezes a que fez a pergunta — só a via depois de recarregar a página.
 */
describe("stream de eventos do chat no site: a resposta chega em todas as janelas do visitante", () => {
  it("a saída que OUTRO stream já marcou `delivered` sai neste também, sem marcar de novo", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 0, statusDaSaida: "delivered" };
    const { canal } = canalDeTeste();
    const texto = await new Response(abrir(duble, canal, 80)).text();

    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
    expect(texto).toContain(`"texto":"${SAIDA.texto}"`);
    // Já estava `delivered`: este stream só mostra, não mexe no estado.
    expect(duble.entregues).toEqual([]);
  });

  it("a mesma saída não sai duas vezes no mesmo stream, mesmo relida já `delivered`", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 0, statusDaSaida: "delivered" };
    const { canal, estado } = canalDeTeste();
    const fluxo = abrir(duble, canal, 150);
    await new Promise((r) => setTimeout(r, 30));
    estado.aoSinal?.();
    await new Promise((r) => setTimeout(r, 30));
    estado.aoSinal?.();

    const texto = await new Response(fluxo).text();

    expect(duble.leituras).toBeGreaterThanOrEqual(2);
    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
  });

  it("o stream lê o que está `sent` e o `delivered` só de pouco antes de ele abrir", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: Number.POSITIVE_INFINITY };
    const { canal } = canalDeTeste();
    const antes = Date.now();
    await new Response(abrir(duble, canal, 60)).text();
    const depois = Date.now();

    expect(duble.filtrosOr?.length).toBe(1);
    const filtro = duble.filtrosOr![0]!;
    const casou = /^status\.eq\.sent,and\(status\.eq\.delivered,delivered_at\.gte\.([^)]+)\)$/.exec(filtro);
    expect(casou).not.toBeNull();
    // Dois minutos antes de o stream abrir: cobre a reabertura, sem reenviar a conversa inteira.
    const desde = Date.parse(casou![1]!);
    expect(desde).toBeGreaterThanOrEqual(antes - 120_000 - 5);
    expect(desde).toBeLessThanOrEqual(depois - 120_000 + 5);
  });

  it("fora do stream a leitura continua a de sempre: só `sent`, sem filtro composto", async () => {
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 0 };
    const saidas = await lerSaidasNovas(adminDeTeste(duble), {
      organizationId: ORG,
      conversationId: CONV,
      limite: 50,
    });

    expect(saidas).toEqual([{ id: SAIDA.id, texto: SAIDA.texto, em: SAIDA.em }]);
    expect(duble.filtrosOr ?? []).toEqual([]);
  });
});

describe("publicar a saída para o visitante", () => {
  it("publica um sinal VAZIO no tópico do VISITANTE (não da conversa) e fecha o canal", async () => {
    const enviados: Array<{ topico?: string; payload?: unknown }> = [];
    let removido = false;
    const cliente = {
      channel: (topico: string) => {
        const canal = {
          on: () => canal,
          subscribe: (cb: (estado: string) => void) => {
            cb("SUBSCRIBED");
            return canal;
          },
          send: async (msg: { payload?: unknown }) => {
            enviados.push({ topico, payload: msg.payload });
            return "ok";
          },
        };
        return canal;
      },
      removeChannel: async () => {
        removido = true;
        return "ok";
      },
    };

    await publicarSaida(cliente as never, {
      organizationId: ORG,
      channelSessionId: CS,
      visitanteId: VIS,
    });

    // O sinal não leva id nem texto: quem acorda lê do banco.
    expect(enviados).toEqual([
      { topico: topicoDoVisitante({ organizationId: ORG, channelSessionId: CS, visitanteId: VIS }), payload: {} },
    ]);
    expect(enviados[0]!.topico).toContain(VIS);
    expect(enviados[0]!.topico).not.toContain(CONV);
    expect(removido).toBe(true);
  });

  it("cliente sem realtime não lança: o envio nunca depende do push", async () => {
    await expect(
      publicarSaida({} as never, { organizationId: ORG, channelSessionId: CS, visitanteId: VIS }),
    ).resolves.toBeUndefined();
  });

  it("canal que não conecta devolve null: o stream sabe que é hora do fallback", async () => {
    const cliente = {
      channel: () => {
        const canal = {
          on: () => canal,
          subscribe: (cb: (estado: string) => void) => {
            cb("CHANNEL_ERROR");
            return canal;
          },
        };
        return canal;
      },
      removeChannel: async () => "ok",
    };
    const canal = canalAoVivo(cliente as never);
    const assinatura = await canal.assinar({
      organizationId: ORG,
      channelSessionId: CS,
      visitanteId: VIS,
      aoSinal: () => undefined,
    });
    expect(assinatura).toBeNull();
  });
});
