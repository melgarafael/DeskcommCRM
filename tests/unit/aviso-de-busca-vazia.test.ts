import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * BUSCA VAZIA AVISA NA CENTRAL (#484, caminho 3) — o laço que não fechava.
 *
 * O caminho 1 (PR #1182) parou de auditar "não achei" como sucesso e o caminho 2
 * (PR #2875) levou o termo para `fn_agent_tool_usage_por_termo`. Faltava o
 * TERCEIRO: nenhum aviso chegava a quem opera. O painel mostrava o número, e
 * número em painel que ninguém abre não é sinal — é arquivo.
 *
 * O aviso nasce com `kind = 'other'` e `ref_kind = 'ai_agent'` (os dois já
 * existem: sem migration, sem tabela nova). O TÍTULO carrega o termo e é a
 * chave da dedup.
 *
 * ─── O PISO E A DEDUP (revisão do mantenedor em 08/12) ──────────────────────
 *
 * A primeira versão abria o aviso na PRIMEIRA busca vazia de cada termo. Numa
 * loja movimentada isso enche a Central de avisos que não pedem ação — e o
 * próprio corpo do aviso admite que, se a loja não vende o item, "não há o que
 * corrigir". O pedido: só abrir quando o MESMO termo voltou vazio N vezes numa
 * janela, com o termo NORMALIZADO (minúsculas, espaços colapsados) e sem
 * reabrir o que já foi resolvido.
 *
 * O dublê abaixo imita o PostgREST de verdade: ele aplica os filtros que o
 * código manda (`eq`, `in`, `gte`, `ilike`), e não devolve tudo. Sem isso um
 * teste de janela ou de empresa passaria sem medir nada.
 */

const h = vi.hoisted(() => ({
  logs: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({ logger: h.logs }));

import {
  abreAvisoDeBuscaVazia,
  AVISO_DE_BUSCA_VAZIA,
  buscaVaziaAVisar,
  corpoDoAvisoDeBuscaVazia,
  tituloDoAvisoDeBuscaVazia,
} from "@/lib/ai/agents/aviso-de-busca-vazia";
import { DICIONARIO } from "@/lib/i18n/dicionario";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const RUN = "3f7c1e50-0000-4000-8000-000000000484";
const AGENTE = "33333333-3333-4333-8333-333333333333";

const AGORA = Date.parse("2026-12-09T12:00:00.000Z");
const DIA = 24 * 60 * 60 * 1000;
const emDias = (dias: number) => new Date(AGORA - dias * DIA).toISOString();

// O código mede a janela com `Date.now()`; as datas daqui são relativas a AGORA.
// Sem congelar o relógio, "6 dias atrás" sai da janela de 7 assim que o dia real
// passa de AGORA + 1 dia — e o teste vira vermelho sozinho.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
});
afterEach(() => {
  vi.useRealTimers();
});

interface Filtro {
  tabela: string;
  op: "eq" | "in" | "gte" | "ilike";
  coluna: string;
  valor: unknown;
}

/** Uma busca vazia já registrada em `api_audit_log` (o caminho 2 é quem grava). */
interface VazioNoAudit {
  termo: string;
  organization_id?: string;
  request_id?: string | null;
  /** ISO — a janela do limiar é medida por aqui. */
  created_at?: string;
}

/** Um aviso já existente na Central (`agent_inbox_items`). */
interface AvisoNoBanco {
  status: "open" | "ack" | "resolved";
  title: string;
  created_at: string;
  /** Omitido = o aviso da empresa do teste (ORG_A). */
  organization_id?: string;
}

interface Duble {
  /** As buscas vazias do termo que o caminho 2 já gravou. */
  vazios?: VazioNoAudit[];
  /** Os avisos que já existem na Central. */
  avisos?: AvisoNoBanco[];
  agente?: string | null;
  locale?: string | null;
  erroNoInsert?: boolean;
  erroNaContagem?: boolean;
  erroNaDedup?: boolean;
}

/** `%` é o curinga do `ilike`; o resto é literal (o dublê recebe o padrão pronto). */
function padraoParaRegex(padrao: string): RegExp {
  const corpo = padrao
    .split("%")
    .map((pedaco) => pedaco.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${corpo}$`, "i");
}

/**
 * O mínimo de `supabase` que o escritor usa, com tudo o que ele perguntou
 * anotado. Aplica os filtros, como o PostgREST faria.
 */
function banco(opcoes: Duble = {}) {
  const inseridos: Record<string, unknown>[] = [];
  const filtros: Filtro[] = [];
  // O aviso gravado passa a existir para a próxima dedup, como no banco real.
  const avisosVivos: AvisoNoBanco[] = [...(opcoes.avisos ?? [])];

  function cadeia(tabela: string) {
    const daVez: Filtro[] = [];

    const linhasDoAudit = () => {
      const doAudit = filtros.filter((f) => f.tabela === "api_audit_log");
      const organizacao = doAudit.find(
        (f) => f.op === "eq" && f.coluna === "organization_id",
      )?.valor;
      const desde = doAudit.find((f) => f.op === "gte" && f.coluna === "created_at")?.valor;
      const padrao = doAudit.find(
        (f) => f.op === "ilike" && f.coluna === "metadata->>termo",
      )?.valor;
      const rx = typeof padrao === "string" ? padraoParaRegex(padrao) : null;
      return (opcoes.vazios ?? [])
        .filter((v) => (v.organization_id ?? ORG_A) === organizacao)
        .filter(
          (v) =>
            desde === undefined ||
            Date.parse(v.created_at ?? new Date(AGORA).toISOString()) >= Date.parse(String(desde)),
        )
        .filter((v) => rx === null || rx.test(v.termo))
        .map((v) => ({ request_id: v.request_id ?? null, termo: v.termo }));
    };

    const linhasDosAvisos = () => {
      const daTabela = filtros.filter((f) => f.tabela === "agent_inbox_items");
      const igual = (coluna: string) =>
        daTabela.find((f) => f.op === "eq" && f.coluna === coluna)?.valor;
      const emLista = (coluna: string) =>
        daTabela.find((f) => f.op === "in" && f.coluna === coluna)?.valor as unknown[] | undefined;
      const statusAceitos = emLista("status");
      return avisosVivos
        .filter(
          (a) =>
            igual("organization_id") === undefined ||
            (a.organization_id ?? ORG_A) === igual("organization_id"),
        )
        .filter((a) => igual("title") === undefined || a.title === igual("title"))
        .filter((a) => igual("status") === undefined || a.status === igual("status"))
        .filter((a) => statusAceitos === undefined || statusAceitos.includes(a.status))
        .map((a) => ({ id: "aviso-1", status: a.status, created_at: a.created_at }));
    };

    const resolver = () => {
      if (tabela === "api_audit_log") {
        if (opcoes.erroNaContagem)
          return { data: null, error: { message: "PostgREST fora" }, count: null };
        return { data: linhasDoAudit(), error: null, count: linhasDoAudit().length };
      }
      if (tabela === "agent_inbox_items") {
        if (opcoes.erroNaDedup)
          return { data: null, error: { message: "PostgREST fora" }, count: null };
        return { data: linhasDosAvisos(), error: null, count: linhasDosAvisos().length };
      }
      return { data: null, error: null, count: null };
    };

    const q: Record<string, unknown> = {
      select: () => q,
      eq: (coluna: string, valor: unknown) => {
        const filtro = { tabela, op: "eq" as const, coluna, valor };
        filtros.push(filtro);
        daVez.push(filtro);
        return q;
      },
      in: (coluna: string, valor: unknown[]) => {
        const filtro = { tabela, op: "in" as const, coluna, valor };
        filtros.push(filtro);
        daVez.push(filtro);
        return q;
      },
      gte: (coluna: string, valor: unknown) => {
        const filtro = { tabela, op: "gte" as const, coluna, valor };
        filtros.push(filtro);
        daVez.push(filtro);
        return q;
      },
      ilike: (coluna: string, valor: unknown) => {
        const filtro = { tabela, op: "ilike" as const, coluna, valor };
        filtros.push(filtro);
        daVez.push(filtro);
        return q;
      },
      limit: () => q,
      order: () => q,
      maybeSingle: async () => {
        if (tabela === "organizations") {
          return { data: { locale: opcoes.locale ?? "pt-BR" }, error: null };
        }
        if (tabela === "ai_agent_runs") {
          return {
            data: opcoes.agente === null ? null : { agent_id: opcoes.agente ?? AGENTE },
            error: null,
          };
        }
        const resolvido = resolver();
        return { data: resolvido.data?.[0] ?? null, error: resolvido.error };
      },
      insert: async (valor: Record<string, unknown>) => {
        inseridos.push(valor);
        avisosVivos.push({
          status: "open",
          title: String(valor.title),
          created_at: new Date(AGORA).toISOString(),
          organization_id: String(valor.organization_id),
        });
        return { error: opcoes.erroNoInsert ? { message: "insert recusado" } : null };
      },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(resolver()).then(resolve),
    };
    return q;
  }

  return {
    cliente: { from: (tabela: string) => cadeia(tabela) },
    inseridos,
    filtros,
    daVez: () => filtros,
  };
}

const ENTRADA = {
  organizationId: ORG_A,
  requestId: RUN,
  toolName: "crm_search_products",
  capacidade: "Buscar produto no catálogo",
  termo: "iphone 15 pro",
};

/** Duas buscas vazias anteriores: é o que faz a chamada de agora ser a terceira. */
const duasVezes = (termo = "iphone 15 pro", organization_id?: string): Duble => ({
  vazios: [
    { termo, organization_id, created_at: emDias(2) },
    { termo, organization_id, created_at: emDias(1) },
  ],
});

describe("buscaVaziaAVisar: quem ganha aviso", () => {
  it("vazio DECLARADO com termo: avisa, e o termo vai junto", () => {
    expect(buscaVaziaAVisar({ motivoDoVazio: "nao_encontrado", termo: "iphone 15 pro" })).toEqual({
      termo: "iphone 15 pro",
    });
  });

  it("o termo sai NORMALIZADO daqui: é a mesma chave do título, da contagem e da dedup", () => {
    expect(
      buscaVaziaAVisar({ motivoDoVazio: "nao_encontrado", termo: "  Pizza   GRANDE " }),
    ).toEqual({
      termo: "pizza grande",
    });
  });

  it("vazio que é RESPOSTA (motivo nulo) não avisa: contato sem pedidos não é defeito", () => {
    expect(buscaVaziaAVisar({ motivoDoVazio: null, termo: "iphone" })).toBeNull();
  });

  it("vazio sem termo nomeável não avisa: sem assunto não há decisão a pedir", () => {
    expect(buscaVaziaAVisar({ motivoDoVazio: "nao_encontrado", termo: null })).toBeNull();
    expect(buscaVaziaAVisar({ motivoDoVazio: "nao_encontrado", termo: "   " })).toBeNull();
  });
});

describe("o PISO: o aviso só abre quando o termo REPETE na janela", () => {
  it("a primeira busca vazia não abre aviso — um cliente perguntando uma vez não pede ação", async () => {
    const { cliente, inseridos } = banco({ vazios: [] });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("a segunda também não: o aviso é da REPETIÇÃO, não da busca", async () => {
    const { cliente, inseridos } = banco({
      vazios: [{ termo: "iphone 15 pro", created_at: emDias(1) }],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("a terceira abre — e a chamada ATUAL conta, mesmo com o audit dela ainda não gravado", async () => {
    const { cliente, inseridos } = banco(duasVezes());

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(true);
    expect(inseridos).toHaveLength(1);
  });

  it("o audit da chamada atual pode JÁ ter chegado: aí ela não conta duas vezes", async () => {
    // Duas linhas: uma anterior e a do PRÓPRIO run de agora (o `void` do runtime
    // pode ter gravado antes da contagem rodar). Somar 1 de novo abriria o aviso
    // na segunda busca, que é justamente o ruído que o piso existe para cortar.
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "iphone 15 pro", created_at: emDias(1) },
        { termo: "iphone 15 pro", request_id: RUN, created_at: new Date(AGORA).toISOString() },
      ],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("termo normalizado conta junto: «Pizza», «pizza » e «PIZZA» são a MESMA busca", async () => {
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "Pizza", created_at: emDias(3) },
        { termo: "pizza ", created_at: emDias(2) },
        { termo: "PIzza", created_at: emDias(1) },
      ],
    });

    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, termo: "  pizza  " }),
    ).resolves.toBe(true);
    // O título é montado com o termo normalizado — é ele que a dedup compara.
    expect(String(inseridos[0]!.title)).toBe(tituloDoAvisoDeBuscaVazia("pizza", "pt-BR"));
    expect(String(inseridos[0]!.title)).toContain("«pizza»");
  });

  it("termo PARECIDO não soma: «pizza grande» não é «pizza»", async () => {
    // O `ilike` do banco é uma peneira larga (o termo vai em pedaços entre `%`);
    // quem decide é a comparação normalizada, senão um termo puxaria o aviso do
    // outro e o piso nunca seria atingido de verdade.
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "pizza grande", created_at: emDias(3) },
        { termo: "pizza grande", created_at: emDias(2) },
        { termo: "pizza grande", created_at: emDias(1) },
      ],
    });

    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, termo: "pizza" }),
    ).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("a janela manda: busca vazia de 8 dias atrás não conta para o piso de 7", async () => {
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "iphone 15 pro", created_at: emDias(20) },
        { termo: "iphone 15 pro", created_at: emDias(9) },
        { termo: "iphone 15 pro", created_at: emDias(8) },
      ],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("a janela é de 7 dias: a busca de 6 dias atrás conta", async () => {
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "iphone 15 pro", created_at: emDias(6) },
        { termo: "iphone 15 pro", created_at: emDias(5) },
      ],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(true);
    expect(inseridos).toHaveLength(1);
  });

  it("a contagem lê só as buscas DECLARADAS vazias da MESMA empresa", async () => {
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "iphone 15 pro", organization_id: ORG_B, created_at: emDias(1) },
        { termo: "iphone 15 pro", organization_id: ORG_B, created_at: emDias(2) },
      ],
    });

    // A empresa B já repetiu o termo; a A não — e a A não pode herdar o aviso.
    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, organizationId: ORG_A }),
    ).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("a mesma repetição na empresa B abre o aviso da B", async () => {
    const { cliente, inseridos } = banco({
      vazios: [
        { termo: "iphone 15 pro", organization_id: ORG_B, created_at: emDias(2) },
        { termo: "iphone 15 pro", organization_id: ORG_B, created_at: emDias(1) },
      ],
    });

    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, organizationId: ORG_B }),
    ).resolves.toBe(true);
    expect(inseridos[0]!.organization_id).toBe(ORG_B);
  });

  it("a contagem morreu: não lança e não abre — o turno do cliente segue", async () => {
    const { cliente, inseridos } = banco({ ...duasVezes(), erroNaContagem: true });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
    expect(h.logs.warn).toHaveBeenCalled();
  });
});

describe("o RESOLVIDO não volta: aviso atendido não reabre para o mesmo termo", () => {
  const tituloDoIphone = tituloDoAvisoDeBuscaVazia("iphone 15 pro", "pt-BR");

  it("resolvido dentro da janela: a busca vazia de novo NÃO reabre o aviso", async () => {
    const { cliente, inseridos } = banco({
      ...duasVezes(),
      avisos: [{ status: "resolved", title: tituloDoIphone, created_at: emDias(2) }],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("resolvido FORA da janela: pode reabrir — o assunto voltou depois de muito tempo", async () => {
    const { cliente, inseridos } = banco({
      ...duasVezes(),
      avisos: [{ status: "resolved", title: tituloDoIphone, created_at: emDias(30) }],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(true);
    expect(inseridos).toHaveLength(1);
  });

  it("«Pizza» e «pizza» são o MESMO aviso: a segunda busca não empilha outro", async () => {
    const { cliente, inseridos } = banco(duasVezes("pizza"));

    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, termo: "Pizza" }),
    ).resolves.toBe(true);
    await expect(
      abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, termo: "pizza" }),
    ).resolves.toBe(false);

    expect(inseridos).toHaveLength(1);
    expect(String(inseridos[0]!.title)).toContain("«pizza»");
  });

  it("aviso ABERTO do mesmo termo continua bloqueando, como antes", async () => {
    const { cliente, inseridos } = banco({
      ...duasVezes(),
      avisos: [{ status: "open", title: tituloDoIphone, created_at: emDias(1) }],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("aviso VISTO (ack) do mesmo termo também bloqueia, mesmo antigo: segue na Central", async () => {
    // `ack` é o operador dizendo "vi" (PATCH em /api/v1/ai/inbox/[id]) — o aviso
    // continua lá, e o precedente do repo trata como aberto
    // (`caso-na-central.handler.ts`). Criado há 30 dias para provar que não é a
    // regra do resolvido-na-janela que segura.
    const { cliente, inseridos } = banco({
      ...duasVezes(),
      avisos: [{ status: "ack", title: tituloDoIphone, created_at: emDias(30) }],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("aviso de OUTRO termo não bloqueia", async () => {
    const { cliente, inseridos } = banco({
      ...duasVezes(),
      avisos: [
        {
          status: "resolved",
          title: tituloDoAvisoDeBuscaVazia("pizza", "pt-BR"),
          created_at: emDias(1),
        },
      ],
    });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(true);
    expect(inseridos).toHaveLength(1);
  });
});

describe("abreAvisoDeBuscaVazia: o aviso na Central", () => {
  it("busca vazia que passou do piso grava o aviso 'other' apontando o agente do run", async () => {
    const { cliente, inseridos } = banco(duasVezes());

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(true);

    expect(inseridos).toHaveLength(1);
    expect(inseridos[0]).toMatchObject({
      organization_id: ORG_A,
      kind: "other",
      severity: "warn",
      title: tituloDoAvisoDeBuscaVazia("iphone 15 pro", "pt-BR"),
      body: corpoDoAvisoDeBuscaVazia({
        termo: "iphone 15 pro",
        capacidade: "Buscar produto no catálogo",
        idioma: "pt-BR",
      }),
      // O botão da Central leva à tela do agente: é lá que fica o painel com os
      // termos que mais falham e o cadastro que resolve.
      ref_kind: "ai_agent",
      ref_id: AGENTE,
    });
    expect(inseridos[0]!.title).toContain("iphone 15 pro");
  });

  it("atendimento do WhatsApp: o requestId é o job, sem run, e o aviso ainda aponta o agente do turno", async () => {
    const { cliente, inseridos } = banco({ ...duasVezes(), agente: null });

    await abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, agentId: AGENTE });

    expect(inseridos[0]).toMatchObject({ ref_kind: "ai_agent", ref_id: AGENTE });
  });

  it("agente que não é uuid não vira referência", async () => {
    const { cliente, inseridos } = banco({ ...duasVezes(), agente: null });

    await abreAvisoDeBuscaVazia(cliente as never, { ...ENTRADA, agentId: "agent-engine" });

    expect(inseridos[0]!.ref_id ?? null).toBeNull();
  });

  it("o aviso nasce no idioma da organização (a Central mostra o texto como foi gravado)", async () => {
    const { cliente, inseridos } = banco({ ...duasVezes(), locale: "es" });

    await abreAvisoDeBuscaVazia(cliente as never, ENTRADA);

    const titulo = String(inseridos[0]!.title);
    expect(titulo).toBe(tituloDoAvisoDeBuscaVazia("iphone 15 pro", "es"));
    expect(titulo).toContain("La búsqueda del agente no encontró");
    expect(String(inseridos[0]!.body)).toContain("no encontró nada");
  });

  it("run que não é de agente (requestId de outra origem) grava sem referência, nunca com a de outra empresa", async () => {
    const { cliente, inseridos } = banco({ ...duasVezes(), agente: null });

    await abreAvisoDeBuscaVazia(cliente as never, ENTRADA);

    expect(inseridos[0]!.ref_kind ?? null).toBeNull();
    expect(inseridos[0]!.ref_id ?? null).toBeNull();
  });

  it("falha do banco não lança: o turno do cliente não morre por causa do aviso", async () => {
    const { cliente } = banco({ ...duasVezes(), erroNoInsert: true });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(h.logs.warn).toHaveBeenCalled();
  });
});

describe("isolamento por organização", () => {
  it("toda leitura e a escrita carregam a organização do turno", async () => {
    const a = banco(duasVezes("iphone 15 pro", ORG_A));
    await abreAvisoDeBuscaVazia(a.cliente as never, { ...ENTRADA, organizationId: ORG_A });

    const b = banco(duasVezes("iphone 15 pro", ORG_B));
    await abreAvisoDeBuscaVazia(b.cliente as never, { ...ENTRADA, organizationId: ORG_B });

    // A dedup e a contagem olham o termo DENTRO da empresa: o aviso da empresa A
    // nunca impede (nem revela) o da B.
    for (const coluna of ["organization_id"]) {
      expect(a.filtros.filter((f) => f.coluna === coluna).map((f) => f.valor)).toContain(ORG_A);
      expect(b.filtros.filter((f) => f.coluna === coluna).map((f) => f.valor)).toContain(ORG_B);
      expect(a.filtros.some((f) => f.valor === ORG_B)).toBe(false);
    }
    expect(a.inseridos[0]!.organization_id).toBe(ORG_A);
    expect(b.inseridos[0]!.organization_id).toBe(ORG_B);
  });
});

describe("i18n: as chaves são literais, têm espanhol e NENHUM marcador cru sobra", () => {
  it("título e corpo do aviso e o bloco do painel existem em pt e em es", () => {
    const chaves = [
      AVISO_DE_BUSCA_VAZIA.titulo,
      AVISO_DE_BUSCA_VAZIA.corpo,
      AVISO_DE_BUSCA_VAZIA.painelTitulo,
      AVISO_DE_BUSCA_VAZIA.painelCorpo,
      AVISO_DE_BUSCA_VAZIA.painelLinha,
    ];
    for (const chave of chaves) {
      expect(DICIONARIO[chave]?.es, `falta espanhol para: ${chave}`).toBeTruthy();
    }
  });

  /**
   * O `preencher` deixa o marcador que não recebeu valor NO LUGAR. O teste
   * antigo conferia só `toContain("no encontró nada")` e passava com a tela
   * mostrando `... en {capacidad} ...` em espanhol: a frase inteira estava
   * certa, menos o buraco. Aqui a régua é o texto FINAL, nos dois idiomas.
   */
  it("o texto final não deixa marcador sem valor em pt nem em es", () => {
    for (const idioma of ["pt-BR", "es"] as const) {
      const corpo = corpoDoAvisoDeBuscaVazia({
        termo: "pizza",
        capacidade: "Buscar produto no catálogo",
        idioma,
      });
      expect(corpo, `marcador cru no corpo (${idioma}): ${corpo}`).not.toMatch(/\{[A-Za-z_]+\}/);
      expect(corpo).toContain("pizza");
      expect(corpo).toContain("Buscar produto no catálogo");

      const titulo = tituloDoAvisoDeBuscaVazia("pizza", idioma);
      expect(titulo, `marcador cru no título (${idioma}): ${titulo}`).not.toMatch(/\{[A-Za-z_]+\}/);
      expect(titulo).toContain("pizza");
    }
  });

  it("sem capacidade conhecida, o corpo cai no rótulo genérico — e não num id cru", () => {
    const generico = {
      "pt-BR": AVISO_DE_BUSCA_VAZIA.capacidadeDesconhecida,
      es: DICIONARIO[AVISO_DE_BUSCA_VAZIA.capacidadeDesconhecida]!.es,
    } as const;
    for (const idioma of ["pt-BR", "es"] as const) {
      const corpo = corpoDoAvisoDeBuscaVazia({ termo: "pizza", capacidade: null, idioma });
      expect(corpo).not.toMatch(/\{[A-Za-z_]+\}/);
      expect(corpo).toContain(generico[idioma]);
    }
  });
});
