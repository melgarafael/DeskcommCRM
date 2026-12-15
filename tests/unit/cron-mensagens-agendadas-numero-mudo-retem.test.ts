import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O NÚMERO MUDO RETÉM O AGENDAMENTO — E ISSO PRECISA DE TESTE (#5358 × #5405).
 *
 * ─── O buraco, medido pelo mantenedor ─────────────────────────────────────
 *
 * A retenção do número mudo na rota do cron era o único trecho do desenho sem
 * teste: tirando o bloco `if (await numeroMudo(...)) { soltar; esperando++ }` de
 * `app/api/v1/cron/mensagens-agendadas/route.ts`, os 8 arquivos de teste do cron
 * e do agendamento seguiam verdes (169 casos). O motivo é este arquivo que
 * faltava: os testes existentes trocam `sessao-do-contato` inteiro por um dublê
 * que só conhece `resolverConversaConectada`, então `avaliarSaudeDoNumero`
 * chegava `undefined`, o `try/catch` da rota engolia o erro e a retenção nunca
 * era exercitada.
 *
 * ─── O que este arquivo trava ──────────────────────────────────────────────
 *
 * Sessão WORKING com envios presos (o "número mudo") ⇒ a linha NÃO é
 * encaminhada: volta para a fila com `claimed_until = null`, `updated_at`
 * carimbado (para ceder a vez, #5060), continua `agendada` com o texto e conta
 * em `esperando`. Número saudável ⇒ encaminha normalmente: sem esse controle,
 * um `return` esquecido no lugar do `continue` passaria por "retenção".
 *
 * A saúde é consultada pela sessão ESCOLHIDA para o envio (a conversa pode ter
 * mudado de conexão, #5185), uma vez por sessão na rodada — o lote repete o
 * mesmo número dezenas de vezes e o diagnóstico lê `messages`.
 */
type LinhaAgendada = {
  id: string;
  organization_id: string;
  contact_id: string;
  conversation_id: string;
  channel_session_id: string;
  created_by_user_id: string | null;
  body: string;
  media_storage_path: string | null;
  media_filename: string | null;
  media_mime: string | null;
  media_size_bytes: number | null;
  scheduled_at: string;
  se_desconectado: "esperar" | "cancelar";
  recorrencia: "nenhuma";
  intervalo_dias: number | null;
  inicio_local: string | null;
  termino_local: string | null;
  tz: string;
  status: "agendada" | "encaminhada" | "falhou" | "cancelada";
  motivo: string | null;
  message_id: string | null;
  claimed_until: string | null;
  created_at: string;
  updated_at: string;
};

type Resumo = { processadas: number; encaminhadas: number; falhas: number; canceladas: number; esperando: number };

const banco = vi.hoisted(() => ({
  linhas: [] as LinhaAgendada[],
  orgs: new Map<string, string>(),
  /** Sessões em que o número está mudo. */
  mudas: new Set<string>(),
  /** Sessão que a rota vai ESCOLHER para o envio (a da conversa mais recente). */
  sessaoDeEnvio: "sessao-1",
  saudeEstoura: false,
  consultasDeSaude: [] as string[],
  encaminhadas: [] as string[],
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

/** Dublê do `createAdminClient`: um PostgREST mínimo, com estado. */
vi.mock("@/lib/supabase/admin", () => {
  type Linha = Record<string, unknown>;
  const texto = (v: unknown): string => String(v ?? "");

  function construtor(): unknown {
    let operacao: "select" | "update" | null = null;
    let patch: Record<string, unknown> = {};
    let devolverLinhas = false;
    let ou: string | null = null;
    let teto: number | null = null;
    const iguais: Array<[string, unknown]> = [];
    const menoresOuIguais: Array<[string, string]> = [];
    const ordens: Array<{ coluna: string; asc: boolean }> = [];

    const casaOu = (linha: Linha, expressao: string): boolean =>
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
              : (linha as Linha)[coluna] === valor,
          ) && menoresOuIguais.every(([coluna, valor]) => texto((linha as Linha)[coluna]) <= valor),
      );
      if (ou) {
        const expressao = ou;
        alvo = alvo.filter((linha) => casaOu(linha as Linha, expressao));
      }

      if (operacao === "update") {
        for (const linha of alvo) Object.assign(linha, patch);
        return { data: devolverLinhas ? alvo.map((linha) => ({ ...linha })) : null, error: null };
      }

      const ordenada = [...alvo].sort((a, b) => {
        for (const { coluna, asc } of ordens) {
          const va = texto((a as Linha)[coluna]);
          const vb = texto((b as Linha)[coluna]);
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
    return { desfecho: "encaminhada", message_id: `msg-${ag.id}` };
  },
}));

/**
 * O dublê do módulo de saúde: `avaliarSaudeDoNumero` responde pelo estado do
 * banco de mentira, e é a ausência dele nos testes antigos que deixava a
 * retenção sem prova.
 */
vi.mock("@/lib/agendamento-mensagem/sessao-do-contato", () => ({
  resolverConversaConectada: async () => ({
    conversation_id: `conversa-${banco.sessaoDeEnvio}`,
    channel_session_id: banco.sessaoDeEnvio,
  }),
  avaliarSaudeDoNumero: async (_admin: unknown, _org: string, sessao: string) => {
    banco.consultasDeSaude.push(sessao);
    if (banco.saudeEstoura) throw new Error("banco fora");
    const mudo = banco.mudas.has(sessao);
    return {
      diagnostico: { mudo, presos: mudo ? 6 : 0, desde: null },
      aviso: mudo ? "manter" : "nada",
    };
  },
}));

function semear(linhas: Array<Partial<LinhaAgendada> & Pick<LinhaAgendada, "id">>): void {
  for (const linha of linhas) {
    banco.linhas.push({
      organization_id: "org-a",
      contact_id: `contato-${linha.id}`,
      conversation_id: "conversa-1",
      channel_session_id: "sessao-1",
      created_by_user_id: "usuario-1",
      body: `corpo ${linha.id}`,
      media_storage_path: null,
      media_filename: null,
      media_mime: null,
      media_size_bytes: null,
      scheduled_at: "2026-01-01T09:00:00.000Z",
      se_desconectado: "esperar",
      recorrencia: "nenhuma",
      intervalo_dias: null,
      inicio_local: null,
      termino_local: null,
      tz: "America/Sao_Paulo",
      status: "agendada",
      motivo: null,
      message_id: null,
      claimed_until: null,
      created_at: "2026-01-01T08:00:00.000Z",
      updated_at: "2026-01-01T08:00:00.000Z",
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
  return linha;
}

beforeEach(() => {
  banco.linhas.length = 0;
  banco.orgs.clear();
  banco.mudas.clear();
  banco.consultasDeSaude.length = 0;
  banco.encaminhadas.length = 0;
  banco.sessaoDeEnvio = "sessao-1";
  banco.saudeEstoura = false;
  banco.orgs.set("org-a", "active");
});

describe("mensagens agendadas — número mudo retém o envio (#5358)", () => {
  it("⭐ número mudo: não encaminha, solta a linha e conta em `esperando`", async () => {
    semear([{ id: "retida", body: "texto original" }]);
    banco.mudas.add("sessao-1");

    const resumo = await rodar();

    expect(resumo.processadas).toBe(1);
    expect(resumo.encaminhadas).toBe(0);
    expect(resumo.esperando).toBe(1);
    expect(banco.encaminhadas).toEqual([]);

    const linha = porId("retida");
    expect(linha.status).toBe("agendada");
    expect(linha.motivo).toBeNull();
    expect(linha.body).toBe("texto original");
    expect(linha.claimed_until).toBeNull();
    // Carimbo da tentativa: sem ele a linha volta a ser a mais antiga da fila.
    expect(linha.updated_at).not.toBe("2026-01-01T08:00:00.000Z");
  });

  it("controle: número saudável encaminha normalmente (a retenção não é um `return`)", async () => {
    semear([{ id: "sai" }]);

    const resumo = await rodar();

    expect(resumo.encaminhadas).toBe(1);
    expect(resumo.esperando).toBe(0);
    expect(banco.encaminhadas).toEqual(["sai"]);
    expect(porId("sai").status).toBe("encaminhada");
    expect(porId("sai").message_id).toBe("msg-sai");
  });

  it("consulta a saúde pela sessão ESCOLHIDA e uma única vez por sessão na rodada", async () => {
    semear([{ id: "a" }, { id: "b" }, { id: "c" }]);
    banco.sessaoDeEnvio = "sessao-nova";
    banco.mudas.add("sessao-nova");

    const resumo = await rodar();

    // O agendamento apontava para `sessao-1`; o envio sai pela `sessao-nova`
    // (conversa mais recente na conexão do mesmo número, #5185).
    expect(banco.consultasDeSaude).toEqual(["sessao-nova"]);
    expect(resumo.esperando).toBe(3);
    expect(resumo.encaminhadas).toBe(0);
    expect(banco.encaminhadas).toEqual([]);
  });

  it("controle: saúde que estoura não segura a fila (aviso não é porteiro)", async () => {
    semear([{ id: "segue" }]);
    banco.saudeEstoura = true;

    const resumo = await rodar();

    expect(resumo.encaminhadas).toBe(1);
    expect(banco.encaminhadas).toEqual(["segue"]);
  });
});
