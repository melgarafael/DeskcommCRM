import { describe, expect, it, vi } from "vitest";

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
 * chave da dedup — a mesma busca não empilha aviso, e termos diferentes são
 * decisões diferentes (cadastrar o produto, ou ensinar o cliente).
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

interface Filtro {
  tabela: string;
  coluna: string;
  valor: unknown;
}

interface Duble {
  aberto?: boolean;
  agente?: string | null;
  locale?: string | null;
  erroNoInsert?: boolean;
  erroNaBusca?: boolean;
}

/** O mínimo de `supabase` que o escritor usa, com tudo o que ele perguntou anotado. */
function banco(opcoes: Duble = {}) {
  const inseridos: Record<string, unknown>[] = [];
  const filtros: Filtro[] = [];

  function cadeia(tabela: string) {
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (coluna: string, valor: unknown) => {
        filtros.push({ tabela, coluna, valor });
        return q;
      },
      limit: () => q,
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
        // agent_inbox_items: a dedup
        if (opcoes.erroNaBusca) return { data: null, error: { message: "PostgREST fora" } };
        return { data: opcoes.aberto ? { id: "aviso-1" } : null, error: null };
      },
      insert: async (valor: Record<string, unknown>) => {
        inseridos.push(valor);
        return { error: opcoes.erroNoInsert ? { message: "insert recusado" } : null };
      },
    };
    return q;
  }

  return { cliente: { from: (tabela: string) => cadeia(tabela) }, inseridos, filtros };
}

const ENTRADA = {
  organizationId: ORG_A,
  requestId: RUN,
  toolName: "crm_search_products",
  capacidade: "Buscar produto no catálogo",
  termo: "iphone 15 pro",
};

describe("buscaVaziaAVisar: quem ganha aviso", () => {
  it("vazio DECLARADO com termo: avisa, e o termo vai junto", () => {
    expect(buscaVaziaAVisar({ motivoDoVazio: "nao_encontrado", termo: "iphone 15 pro" })).toEqual({
      termo: "iphone 15 pro",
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

describe("abreAvisoDeBuscaVazia: o aviso na Central", () => {
  it("busca vazia grava o aviso 'other' apontando o agente do run", async () => {
    const { cliente, inseridos } = banco();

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

  it("o aviso nasce no idioma da organização (a Central mostra o texto como foi gravado)", async () => {
    const { cliente, inseridos } = banco({ locale: "es" });

    await abreAvisoDeBuscaVazia(cliente as never, ENTRADA);

    const titulo = String(inseridos[0]!.title);
    expect(titulo).toBe(tituloDoAvisoDeBuscaVazia("iphone 15 pro", "es"));
    expect(titulo).toContain("La búsqueda del agente no encontró");
    expect(String(inseridos[0]!.body)).toContain("no encontró nada");
  });

  it("a MESMA busca não empilha: com um aviso aberto do mesmo termo, não insere outro", async () => {
    const { cliente, inseridos } = banco({ aberto: true });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(inseridos).toEqual([]);
  });

  it("run que não é de agente (requestId de outra origem) grava sem referência, nunca com a de outra empresa", async () => {
    const { cliente, inseridos } = banco({ agente: null });

    await abreAvisoDeBuscaVazia(cliente as never, ENTRADA);

    expect(inseridos[0]!.ref_kind ?? null).toBeNull();
    expect(inseridos[0]!.ref_id ?? null).toBeNull();
  });

  it("falha do banco não lança: o turno do cliente não morre por causa do aviso", async () => {
    const { cliente } = banco({ erroNoInsert: true });

    await expect(abreAvisoDeBuscaVazia(cliente as never, ENTRADA)).resolves.toBe(false);
    expect(h.logs.warn).toHaveBeenCalled();
  });
});

describe("isolamento por organização", () => {
  it("toda leitura e a escrita carregam a organização do turno", async () => {
    const a = banco();
    await abreAvisoDeBuscaVazia(a.cliente as never, { ...ENTRADA, organizationId: ORG_A });

    const b = banco();
    await abreAvisoDeBuscaVazia(b.cliente as never, { ...ENTRADA, organizationId: ORG_B });

    // A dedup olha o termo DENTRO da empresa: o aviso da empresa A nunca
    // impede (nem revela) o da B.
    for (const coluna of ["organization_id"]) {
      expect(a.filtros.filter((f) => f.coluna === coluna).map((f) => f.valor)).toContain(ORG_A);
      expect(b.filtros.filter((f) => f.coluna === coluna).map((f) => f.valor)).toContain(ORG_B);
      expect(a.filtros.some((f) => f.valor === ORG_B)).toBe(false);
    }
    expect(a.inseridos[0]!.organization_id).toBe(ORG_A);
    expect(b.inseridos[0]!.organization_id).toBe(ORG_B);
  });
});

describe("i18n: as chaves são literais e têm espanhol", () => {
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
});
