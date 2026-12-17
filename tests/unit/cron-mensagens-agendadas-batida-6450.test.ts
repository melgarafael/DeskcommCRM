import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A TRAVA DO CRON DEVE CONTAR DO CLAIM E SE MANTER VIVA ENQUANTO O ENVIO RODA (#6450).
 *
 * ─── O defeito, medido (issue #6450) ────────────────────────────────────────
 *
 * O cron roda por minuto e reclama até 50 linhas por rodada. O claim carimbava
 * `claimed_until = agora + TRAVA_S` com o `agora` DA ABERTURA DA RODADA: com o
 * lote demorando (envios lentos, anexos a copiar), as linhas do fim eram
 * claimadas quando a trava — contada de antes — já tinha quase vencido. E o
 * envio em si podia ultrapassar os 300 s: o `sendMessageHandler` insere a linha
 * `queued` e o cliente a recebe quando o canal responder. Vencida a trava com o
 * envio ainda a caminho, a rodada seguinte reclamava a linha, reencontrava a
 * mensagem `queued` no replay do 23505 (que só devolve sem reenviar quando a
 * mensagem já está em `sent`/`failed`) e MANDAVA DE NOVO — o cliente recebia
 * a mesma mensagem duas vezes.
 *
 * ─── O conserto que este teste trava ────────────────────────────────────────
 *
 * 1. A trava conta do MOMENTO DO CLAIM (`new Date()` no claim), não da
 *    abertura da rodada: a linha reclamada nos segundo 240 da rodada nasce com
 *    300 s pela frente, e não com 60.
 * 2. O envio roda sob a batida (`comLeaseVivo`, a mesma da fila do agent-engine):
 *    a cada TRAVA_S/3 a trava se renova com compare-and-set no valor que ESTE
 *    claim gravou. Se a rodada morre, a batida morre junto e a trava vence no
 *    ritmo de antes — a linha volta para a fila, como sempre. Se outra rodada
 *    reclamou a linha, o CAS falha e a batida para, sem por cima da trava de
 *    quem reclamou depois. O teto (3×TRAVA_S) garante que um envio travado
 *    não segura a linha para nunca.
 *
 * O dublê é um banco de mentira com estado: só ele distingue "a rodada
 * reclamou a linha" de "a rodada renovou a trava" — o CAS do `claimed_until`
 * precisa de uma linha que VALHA, não de um mock que devolve sempre sim.
 */

type LinhaAgendada = {
  id: string;
  organization_id: string;
  contact_id: string;
  channel_session_id: string;
  created_by_user_id: string | null;
  body: string;
  scheduled_at: string;
  se_desconectado: "esperar" | "cancelar";
  status: "agendada" | "encaminhada" | "falhou" | "cancelada";
  motivo: string | null;
  message_id: string | null;
  claimed_until: string | null;
  created_at: string;
  updated_at: string;
};

type Resumo = {
  processadas: number;
  encaminhadas: number;
  falhas: number;
  canceladas: number;
  esperando: number;
};

const T0 = new Date("2026-06-01T12:00:00.000Z");
const TRAVA_MS = 300_000;
const iso = (msDesdeEpoca: number): string => new Date(msDesdeEpoca).toISOString();
const base = T0.getTime();

const banco = vi.hoisted(() => ({
  linhas: [] as Array<Record<string, unknown>>,
  orgs: new Map<string, string>(),
  encaminhadas: [] as string[],
  /** Quando true, o envio da próxima linha fica pendente até o teste soltar. */
  prenderEnvio: false,
  pendente: null as null | { desfecho: { desfecho: string; message_id: string } },
  /** Travas de CLAIM carimbadas (update com `or`) — a linha pode encerrar com trava nula. */
  carimbos: [] as Array<{ id: string; trava: string }>,
  /** Quantas das próximas batidas (update com CAS em `claimed_until`) o banco recusa com erro. */
  falhasDaBatida: 0,
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

vi.mock("@/lib/supabase/admin", () => {
  const texto = (v: unknown): string => String(v ?? "");

  function construtor(): unknown {
    let operacao: "select" | "update" | null = null;
    let patch: Record<string, unknown> = {};
    let devolverLinhas = false;
    let ou: string | null = null;
    const iguais: Array<[string, unknown]> = [];
    const menoresOuIguais: Array<[string, string]> = [];
    const ordens: Array<{ coluna: string; asc: boolean }> = [];
    let teto: number | null = null;

    const casaOu = (linha: Record<string, unknown>, expressao: string): boolean =>
      expressao.split(",").some((condicao) => {
        const [coluna, operador, ...resto] = condicao.split(".");
        const alvo = resto.join(".");
        if (coluna !== "claimed_until") return false;
        if (operador === "is" && alvo === "null") return linha.claimed_until == null;
        if (operador === "lt") return linha.claimed_until != null && texto(linha.claimed_until) < alvo;
        return false;
      });

    const executar = () => {
      let alvo = banco.linhas.filter(
        (linha) =>
          iguais.every(([coluna, valor]) =>
            coluna === "organizations.status"
              ? banco.orgs.get(String(linha.organization_id)) === valor
              : linha[coluna] === valor,
          ) && menoresOuIguais.every(([coluna, valor]) => texto(linha[coluna]) <= valor),
      );
      if (ou) alvo = alvo.filter((linha) => casaOu(linha, ou as string));

      if (operacao === "update") {
        if (banco.falhasDaBatida > 0 && iguais.some(([coluna]) => coluna === "claimed_until")) {
          banco.falhasDaBatida -= 1;
          return { data: null, error: { message: "upstream request timeout" } };
        }
        if (ou) for (const linha of alvo) banco.carimbos.push({ id: String(linha.id), trava: texto(patch.claimed_until) });
        for (const linha of alvo) Object.assign(linha, patch);
        return { data: devolverLinhas ? alvo.map((linha) => ({ ...linha })) : null, error: null };
      }

      const ordenada = [...alvo].sort((a, b) => {
        for (const { coluna, asc } of ordens) {
          const va = texto(a[coluna]);
          const vb = texto(b[coluna]);
          if (va === vb) continue;
          return (va < vb ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      const recortada = teto == null ? ordenada : ordenada.slice(0, teto);
      return {
        data: recortada.map((linha) => ({
          id: linha.id,
          organizations: { status: banco.orgs.get(String(linha.organization_id)) },
        })),
        error: null,
      };
    };

    const cadeia: Record<string, unknown> = {
      select: () => {
        if (operacao === "update") devolverLinhas = true;
        else operacao = "select";
        return cadeia;
      },
      update: (alteracoes: Record<string, unknown>) => {
        operacao = "update";
        patch = alteracoes;
        return cadeia;
      },
      eq: (coluna: string, valor: unknown) => {
        iguais.push([coluna, valor]);
        return cadeia;
      },
      lte: (coluna: string, valor: string) => {
        menoresOuIguais.push([coluna, valor]);
        return cadeia;
      },
      or: (expressao: string) => {
        ou = expressao;
        return cadeia;
      },
      order: (coluna: string, opcoes?: { ascending?: boolean }) => {
        ordens.push({ coluna, asc: opcoes?.ascending !== false });
        return cadeia;
      },
      limit: (n: number) => {
        teto = n;
        return cadeia;
      },
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve(executar()),
    };
    return cadeia;
  }

  return { createAdminClient: () => ({ from: () => construtor() }) };
});

vi.mock("@/lib/agendamento-mensagem/envio", () => ({
  autorAindaTemAcesso: async () => true,
  encaminharAgendamento: async (_admin: unknown, ag: { id: string }) => {
    banco.encaminhadas.push(ag.id);
    if (banco.prenderEnvio) {
      return await new Promise<{ desfecho: string; message_id: string }>((resolver) => {
        banco.pendente = { desfecho: resolver as unknown as { desfecho: string; message_id: string } };
      });
    }
    return { desfecho: "encaminhada", message_id: `msg-${ag.id}` };
  },
}));

vi.mock("@/lib/agendamento-mensagem/sessao-do-contato", () => ({
  resolverConversaConectada: async (_admin: unknown, _org: string, _contato: string, sessao: string) => ({
    conversation_id: `conversa-${sessao}`,
    channel_session_id: sessao,
  }),
  avaliarSaudeDoNumero: async () => ({ diagnostico: { mudo: false } }),
}));

function semear(linhas: Array<Partial<LinhaAgendada> & Pick<LinhaAgendada, "id">>): void {
  for (const linha of linhas) {
    banco.linhas.push({
      organization_id: "org-a",
      contact_id: `contato-${linha.id}`,
      channel_session_id: "sessao-1",
      created_by_user_id: "usuario-1",
      body: `corpo ${linha.id}`,
      scheduled_at: "2026-06-01T11:00:00.000Z",
      se_desconectado: "cancelar",
      status: "agendada",
      motivo: null,
      message_id: null,
      claimed_until: null,
      created_at: "2026-06-01T10:00:00.000Z",
      updated_at: "2026-06-01T10:00:00.000Z",
      ...linha,
    });
  }
}

async function rodar(): Promise<Resumo> {
  const { GET } = await import("@/app/api/v1/cron/mensagens-agendadas/route");
  const resposta = await GET(new NextRequest("http://localhost/api/v1/cron/mensagens-agendadas"));
  expect(resposta.status).toBe(200);
  const corpo = (await resposta.json()) as { data: Resumo };
  return corpo.data;
}

function porId(id: string): LinhaAgendada {
  const linha = banco.linhas.find((l) => l.id === id);
  if (!linha) throw new Error(`linha ${id} sumiu do dublê`);
  return linha as LinhaAgendada;
}

function soltarEnvio(): void {
  const pendente = banco.pendente as unknown as {
    desfecho: (v: { desfecho: string; message_id: string }) => void;
  } | null;
  banco.pendente = null;
  pendente?.desfecho({ desfecho: "encaminhada", message_id: "msg-enviada" });
}

/**
 * Bombeia as microtarefas até o envio pendente existir — a rodada tem de estar
 * DENTRO do envio antes de o relógio andar. Sem isso, o `import()` da rota só
 * resolve dentro do `advanceTimersByTimeAsync` e o `agora` da rodada nasce já
 * adiantado: o teste passaria por coincidência, não por conserto.
 */
async function ateEnvioPendente(): Promise<void> {
  for (let i = 0; banco.pendente === null && i < 50; i += 1) {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(banco.pendente).not.toBeNull();
}

beforeEach(async () => {
  // Pré-carga da rota: o `import()` de `rodar()` resolve do registro em
  // microtarefa. Sem isso, o módulo só chega depois de macrotarefas reais —
  // fora do alcance do relógio falso — e a rodada nasce atrasada demais.
  await import("@/app/api/v1/cron/mensagens-agendadas/route");
  vi.useFakeTimers({ now: T0 });
  banco.linhas.length = 0;
  banco.orgs.clear();
  banco.encaminhadas.length = 0;
  banco.prenderEnvio = false;
  banco.pendente = null;
  banco.carimbos.length = 0;
  banco.falhasDaBatida = 0;
  banco.orgs.set("org-a", "active");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mensagens agendadas — trava do claim e batida do envio (#6450)", () => {
  it("a trava do 2º claim conta do momento do claim: linha claimada aos 240s da rodada nasce com trava aos 540s, não aos 300s", async () => {
    // A 1ª linha prende o envio por 240 s (envio lento de canal real). Enquanto
    // ela roda, a rodada não alcança a 2ª. Soltando o envio, a 2ª é claimada
    // aos 240 s — e a trava dela tem de contar DESSA hora.
    banco.prenderEnvio = true;
    semear([{ id: "lenta" }, { id: "depois" }]);

    const rodada = rodar();
    await ateEnvioPendente();
    await vi.advanceTimersByTimeAsync(240_000);
    soltarEnvio();
    banco.prenderEnvio = false; // o envio da 2ª linha é rápido
    const resumo = await rodada;

    expect(resumo.encaminhadas).toBe(2);
    const depois = porId("depois");
    // O carimbo do claim, não o estado final: o desfecho sempre solta a trava.
    // Com a trava contada da abertura da rodada seria `base + 300_000`.
    const carimbo = banco.carimbos.find((c) => c.id === "depois");
    expect(carimbo?.trava).toBe(iso(base + 240_000 + TRAVA_MS));
    expect(depois.status).toBe("encaminhada");
  });

  it("a trava vencida no meio do envio não devolve a linha: a batida segura o claim e a rodada seguinte NÃO reenvia", async () => {
    // O coração da #6450: o envio passa dos 300 s (mensagem `queued` a caminho).
    // A rodada seguinte, aos 360 s, NÃO pode reclamar a linha — a batida
    // renovou a trava aos 100/200/300 s. Com o código de antes, ela reclamava
    // e mandava de novo.
    banco.prenderEnvio = true;
    semear([{ id: "lenta" }]);

    const primeira = rodar();
    await ateEnvioPendente();
    await vi.advanceTimersByTimeAsync(360_000);

    const segunda = await rodar();
    expect(segunda.processadas).toBe(0);

    soltarEnvio();
    const resumo = await primeira;
    expect(resumo.encaminhadas).toBe(1);
    expect(banco.encaminhadas).toEqual(["lenta"]);
  });

  it("a batida renova a trava durante o envio longo: `claimed_until` anda em TRAVA_S a cada batida", async () => {
    banco.prenderEnvio = true;
    semear([{ id: "lenta" }]);

    const rodada = rodar();
    await ateEnvioPendente();
    await vi.advanceTimersByTimeAsync(320_000);

    const lenta = porId("lenta");
    // Batidas aos 100/200/300 s: a última carimbou claimed_until = 300 + 300.
    expect(lenta.claimed_until).toBe(iso(base + 300_000 + TRAVA_MS));

    soltarEnvio();
    await rodada;
    expect(porId("lenta").claimed_until).toBeNull();
  });

  it("a batida usa compare-and-set: se outra rodada reclamou a linha, a batida para e não por cima da trava alheia", async () => {
    banco.prenderEnvio = true;
    semear([{ id: "lenta" }]);

    const rodada = rodar();
    await ateEnvioPendente();

    // Outra rodada reclamou a linha (a trava do primeiro claim venceu num
    // cenário de antes do conserto) e carimbou a própria.
    const travaAlheia = iso(base + 900_000);
    porId("lenta").claimed_until = travaAlheia;

    await vi.advanceTimersByTimeAsync(300_000);
    // A batida perdeu o lease no primeiro tique e calou: a trava alheia segue intacta.
    expect(porId("lenta").claimed_until).toBe(travaAlheia);

    soltarEnvio();
    await rodada;
  });

  it("falha do banco numa batida não encerra a batida: a seguinte renova a trava", async () => {
    // O cliente do banco não lança: num 5xx devolve `error` e `data: null`. Se a
    // batida lesse isso como "trava perdida", calaria de vez e a trava venceria
    // aos 300 s com o envio a caminho. Ela tem de tentar de novo aos 200 s.
    banco.prenderEnvio = true;
    banco.falhasDaBatida = 1;
    semear([{ id: "lenta" }]);

    const rodada = rodar();
    await ateEnvioPendente();
    await vi.advanceTimersByTimeAsync(120_000);
    // A batida dos 100 s falhou: a trava ainda é a do claim.
    expect(banco.falhasDaBatida).toBe(0);
    expect(porId("lenta").claimed_until).toBe(iso(base + TRAVA_MS));

    await vi.advanceTimersByTimeAsync(100_000);
    // A dos 200 s renovou.
    expect(porId("lenta").claimed_until).toBe(iso(base + 200_000 + TRAVA_MS));

    soltarEnvio();
    await rodada;
  });

  it("envio rápido segue igual: uma linha, um envio, linha `encaminhada` e trava solta", async () => {
    semear([{ id: "normal" }]);

    const resumo = await rodar();

    expect(resumo).toEqual({ processadas: 1, encaminhadas: 1, falhas: 0, canceladas: 0, esperando: 0 });
    const normal = porId("normal");
    expect(normal.status).toBe("encaminhada");
    expect(normal.message_id).toBe("msg-normal");
    expect(normal.claimed_until).toBeNull();
    expect(banco.encaminhadas).toEqual(["normal"]);
  });

  it("o teto da batida é 3×TRAVA_S: envio travado além disso deixa a linha voltar para a fila", async () => {
    // Envio pendente além do teto (900 s): a batida para aos 900 s, a última
    // trava vence aos 800 + 300 s e a rodada aos 1200 s reclama a linha — o
    // comportamento de antes, de propósito: um envio que nunca resolve não
    // segura a linha para sempre.
    banco.prenderEnvio = true;
    semear([{ id: "travada" }]);

    const primeira = rodar();
    await ateEnvioPendente();
    await vi.advanceTimersByTimeAsync(1_200_000);

    banco.prenderEnvio = false; // a rodada que reclamar a linha envia rápido
    const segunda = await rodar();
    expect(segunda.processadas).toBe(1);
    expect(banco.encaminhadas).toEqual(["travada", "travada"]);

    soltarEnvio();
    await primeira;
  });
});
