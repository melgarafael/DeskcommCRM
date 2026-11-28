/**
 * O stream do chat no site entrega as respostas por PUSH — e cai no fallback quando o canal não
 * conecta (issue #5375).
 *
 * O defeito que estes testes guardam: o stream lia o banco a cada 2 s por janela aberta (~30
 * consultas por minuto por visitante). Aqui o relógio é o de verdade e a duração é curta: o que
 * se mede é a CONTAGEM de leituras, não o tempo.
 *
 * Os dois lados:
 *  - push: a saída sai pelo canal, e o banco é lido UMA vez (a recuperação da conexão);
 *  - fallback: sem canal, a saída sai pela leitura periódica, e o stream avisa `: modo=fallback`.
 */
import { describe, expect, it, vi } from "vitest";

import { abrirFluxoDeEventos } from "@/lib/channels/webchat/eventos";
import {
  canalAoVivo,
  publicarSaida,
  topicoDoVisitante,
  type SaidaAoVivo,
} from "@/lib/channels/webchat/saidas-ao-vivo";

const ORG = "22222222-2222-4222-8222-222222222222";
const CS = "11111111-1111-4111-8111-111111111111";
const VIS = "44444444-4444-4444-8444-444444444444";
const CONV = "55555555-5555-4555-8555-555555555555";

/** Saída `sent` que o dublê devolve na leitura por fallback. */
const SAIDA: SaidaAoVivo = { id: "saida-1", texto: "oi", em: "2026-11-20T12:00:00.000Z" };

interface Duble {
  leituras: number;
  entregues: Array<{ id: string; conversationId: string }>;
  /** Quantas leituras de `messages` ainda respondem vazio antes de devolver a saída `sent`. */
  vaziasAntesDaSaida: number;
}

function adminDeTeste(d: Duble) {
  const consulta = (tabela: string, atualizando = false) => {
    const c = {
      select: () => c,
      update: () => consulta(tabela, true),
      eq: () => c,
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
            data: devolve ? [{ id: SAIDA.id, body: SAIDA.texto, created_at: SAIDA.em }] : [],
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

/** Canal de push de mentira: guarda quem assinou e entrega quando o teste manda. */
function canalDeTeste() {
  const estado: { aoSaida: ((s: SaidaAoVivo) => void) | null; assinou: boolean; cancelou: boolean } = {
    aoSaida: null,
    assinou: false,
    cancelou: false,
  };
  const canal = {
    async assinar(p: { aoSaida: (s: SaidaAoVivo) => void }) {
      estado.assinou = true;
      estado.aoSaida = p.aoSaida;
      return {
        cancelar() {
          estado.cancelou = true;
        },
      };
    },
  };
  return { canal, estado };
}

function abrir(duble: Duble, canal: ReturnType<typeof canalDeTeste>["canal"] | null, ms = 150) {
  return abrirFluxoDeEventos({
    admin: adminDeTeste(duble),
    organizationId: ORG,
    channelSessionId: CS,
    visitanteId: VIS,
    canal,
    duracaoMs: ms,
    intervaloMs: 10,
    intervaloDeSegurancaMs: 10_000,
  });
}

function idsEntregues(texto: string): string[] {
  return texto
    .split("\n\n")
    .filter((bloco) => bloco.startsWith("event: mensagem"))
    .map((bloco) => (JSON.parse(bloco.split("\n")[1]!.slice("data: ".length)) as { id: string }).id);
}

describe("stream de eventos do chat no site: push com fallback medido", () => {
  it("com o canal de pé, a saída sai por push e o banco é lido uma vez só (a recuperação)", async () => {
    // A recuperação da conexão vem vazia: quem entrega é o PUSH.
    const duble: Duble = { leituras: 0, entregues: [], vaziasAntesDaSaida: 1 };
    const { canal, estado } = canalDeTeste();
    const fluxo = abrir(duble, canal);

    // O push chega com o stream já aberto: é o caminho quente.
    await new Promise((r) => setTimeout(r, 30));
    estado.aoSaida?.(SAIDA);

    const texto = await new Response(fluxo).text();

    expect(texto).toContain(": modo=push");
    // UMA leitura: a recuperação da conexão. Nenhuma leitura periódica no caminho quente.
    expect(duble.leituras).toBe(1);
    expect(idsEntregues(texto)).toEqual([SAIDA.id]);
    expect(duble.entregues.length).toBe(1);
    expect(estado.cancelou).toBe(true);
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

describe("publicar a saída para o visitante", () => {
  it("publica no tópico do VISITANTE (não da conversa) e fecha o canal", async () => {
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
      saida: SAIDA,
    });

    expect(enviados).toEqual([
      { topico: topicoDoVisitante({ organizationId: ORG, channelSessionId: CS, visitanteId: VIS }), payload: SAIDA },
    ]);
    expect(enviados[0]!.topico).toContain(VIS);
    expect(enviados[0]!.topico).not.toContain(CONV);
    expect(removido).toBe(true);
  });

  it("cliente sem realtime não lança: o envio nunca depende do push", async () => {
    await expect(
      publicarSaida({} as never, { organizationId: ORG, channelSessionId: CS, visitanteId: VIS, saida: SAIDA }),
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
      aoSaida: () => undefined,
    });
    expect(assinatura).toBeNull();
  });
});
