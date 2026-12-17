/**
 * A FRASE DO AVISO DE PASSAGEM QUANDO A CONVERSA NÃO TEM AGENTE ATIVO (#5560).
 *
 * ## O defeito medido
 *
 * O cliente reclamou numa instalação real: a passagem por sentimento negativo
 * (`low_sentiment`) mandou a frase PADRÃO do produto, mesmo com a «Frase do
 * aviso de passagem» configurada no agente. `fraseDoAgente()` lia só
 * `conversations.active_ai_agent_id`; com o campo nulo, devolvia `null` e o
 * texto do produto vencia em silêncio.
 *
 * O worker de clima responde «quem atende esta conversa?» por
 * `resolverAgenteDaConversa()` (stickiness → versão publicada no número →
 * agente único). Este arquivo mede que o aviso do caminho de sentimento passa a
 * usar a MESMA régua, e que a frase lida é a do agente resolvido.
 *
 * ## O que fica de fora, de propósito
 *
 * `mcp_externo` e os demais motivos continuam no caminho antigo: um agente
 * externo pode nunca ter sido atendido pelo agente local, e herdar a frase dele
 * seria trocar um defeito por outro. O último bloco prende isso.
 *
 * ## Direção de falha
 *
 * Leitura que falha (erro devolvido, exceção, conversa sumida) NÃO pode virar
 * "lista vazia": com um agente só na organização, a régua elegeria esse agente e
 * mandaria a frase dele. O teste de erro nos agentes devolve a linha JUNTO com o
 * erro justamente para provar que o erro vence.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const enviar = vi.fn();

vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: (...args: unknown[]) => enviar(...args),
}));
vi.mock("@/lib/escalacao/atendentes", () => ({
  carregarRosterDeAtendimento: vi.fn(async () => []),
  podeAssumirAgora: vi.fn(() => false),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { avisarLeadDoCrm } from "@/lib/ai/handoff/aviso-ao-lead";
import { textoDoAviso } from "@/lib/escalacao/aviso-ao-lead";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";

const AGENTE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENTE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const FRASE_A = "Já chamei o time, pode ficar tranquilo!";
const FRASE_B = "Um atendente humano já está a caminho.";

/** A frase do produto para o motivo genérico, com a equipe vazia do dublê. */
const PADRAO = textoDoAviso("outro", { total: 0, disponiveis: 0 }, CONTATO);
/** O mesmo, para o motivo que tem frase própria (`requested_human`). */
const PADRAO_PEDIU_HUMANO = textoDoAviso("pediu_humano", { total: 0, disponiveis: 0 }, CONTATO);

type ConversaFalsa = { active_ai_agent_id: string | null; channel_session_id: string | null };

type AgenteFalso = {
  id: string;
  config: Record<string, unknown>;
  kind: string;
  channel: string;
  is_active: boolean;
  paused_at: string | null;
  published_version_id: string | null;
  archived_at: string | null;
  priority: number;
  created_at: string;
};

function agente(id: string, frase: string | null, extras: Partial<AgenteFalso> = {}): AgenteFalso {
  return {
    id,
    config: frase === null ? {} : { aviso_de_handoff: frase },
    kind: "rag_bot",
    channel: "whatsapp",
    is_active: true,
    paused_at: null,
    published_version_id: `versao-${id}`,
    archived_at: null,
    priority: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    ...extras,
  };
}

type ErroEm = "conversa" | "versoes" | "agentes" | null;

interface Cenario {
  conversa?: ConversaFalsa | null;
  agentes?: AgenteFalso[];
  versoes?: string[];
  erroEm?: ErroEm;
  lancarEm?: ErroEm;
}

/**
 * Cliente supabase-js de mentira. `messages` responde "a IA já falou" (a
 * precondição das guardas), `organizations` responde o idioma; o resto vem do
 * cenário. As consultas de lista são `thenable` porque o código faz `await`
 * direto no construtor do supabase-js.
 */
function banco(cenario: Cenario = {}) {
  const {
    conversa = { active_ai_agent_id: null, channel_session_id: null },
    agentes = [],
    versoes = [],
    erroEm = null,
    lancarEm = null,
  } = cenario;
  let direcao = "";

  const falha = (onde: string) => ({ message: `falha em ${onde}` });

  return {
    from(tabela: string) {
      if (tabela === "messages") {
        // `.in("sent_via", …)` é a leitura da resposta de GENTE (guarda 3, #4797):
        // ninguém da equipe respondeu, então o cliente está esperando.
        let soDeGente = false;
        const cadeia = {
          select: () => cadeia,
          eq: (coluna: string, valor: unknown) => {
            if (coluna === "direction") direcao = String(valor);
            return cadeia;
          },
          in: () => {
            soDeGente = true;
            return cadeia;
          },
          order: () => cadeia,
          limit: () => {
            const dados = soDeGente
              ? []
              : direcao === "outbound"
                ? [{ metadata: null, created_at: new Date().toISOString(), status: "sent" }]
                : null;
            return Object.assign(Promise.resolve({ data: dados, error: null }), {
              maybeSingle: async () => ({ data: null, error: null }),
            });
          },
        };
        return cadeia;
      }

      if (tabela === "organizations") {
        const cadeia = {
          select: () => cadeia,
          eq: () => cadeia,
          maybeSingle: async () => ({ data: { locale: "pt-BR" }, error: null }),
        };
        return cadeia;
      }

      if (tabela === "conversations") {
        // A guarda 3 (#4797) lê `last_inbound_at` antes da frase: aqui ela sempre
        // vê um cliente esperando, porque este arquivo mede QUAL frase sai, não SE
        // sai. As falhas do cenário valem só para a leitura da frase.
        let colunas = "";
        const cadeia = {
          select: (lista: string) => {
            colunas = lista;
            return cadeia;
          },
          eq: () => cadeia,
          maybeSingle: async () => {
            if (colunas.includes("last_inbound_at")) {
              return {
                data: {
                  last_inbound_at: new Date(Date.now() - 60_000).toISOString(),
                  channel_session_id: conversa?.channel_session_id ?? null,
                },
                error: null,
              };
            }
            if (lancarEm === "conversa") throw new Error("conversa explodiu");
            if (erroEm === "conversa") return { data: conversa, error: falha("conversa") };
            return { data: conversa, error: null };
          },
        };
        return cadeia;
      }

      if (tabela === "ai_agent_versions") {
        const cadeia = {
          select: () => cadeia,
          eq: () => cadeia,
          then: (resolver: (v: unknown) => unknown, rejeitar?: (e: unknown) => unknown) => {
            if (lancarEm === "versoes") throw new Error("versoes explodiu");
            const resultado =
              erroEm === "versoes"
                ? { data: versoes.map((id) => ({ id })), error: falha("versoes") }
                : { data: versoes.map((id) => ({ id })), error: null };
            return Promise.resolve(resultado).then(resolver, rejeitar);
          },
        };
        return cadeia;
      }

      if (tabela === "ai_agents") {
        // `eq("id", ...)` atende o caminho antigo (`maybeSingle`); `is()` +
        // `await` atende a consulta de candidatos da régua nova.
        let idDoAgente: string | null = null;
        const cadeia = {
          select: () => cadeia,
          eq: (coluna: string, valor: unknown) => {
            if (coluna === "id") idDoAgente = String(valor);
            return cadeia;
          },
          is: () => cadeia,
          maybeSingle: async () => {
            if (lancarEm === "agentes") throw new Error("agentes explodiu");
            const encontrado = agentes.find((a) => a.id === idDoAgente) ?? null;
            return {
              data: encontrado === null ? null : { config: encontrado.config },
              error: erroEm === "agentes" ? falha("agentes") : null,
            };
          },
          then: (resolver: (v: unknown) => unknown, rejeitar?: (e: unknown) => unknown) => {
            if (lancarEm === "agentes") throw new Error("agentes explodiu");
            const resultado =
              erroEm === "agentes"
                ? { data: agentes, error: falha("agentes") }
                : { data: agentes, error: null };
            return Promise.resolve(resultado).then(resolver, rejeitar);
          },
        };
        return cadeia;
      }

      throw new Error(`tabela inesperada: ${tabela}`);
    },
  } as never;
}

/** O corpo que saiu, com a garantia de que saiu UMA vez. */
function corpoUnico(): string {
  expect(enviar).toHaveBeenCalledTimes(1);
  return (enviar.mock.calls[0] as unknown as [unknown, unknown, { body: string }])[2].body;
}

function avisar(
  cenario: Cenario = {},
  extra: { reason?: string; origem?: "sentimento" | "mcp_externo" } = {},
): Promise<unknown> {
  return avisarLeadDoCrm(banco(cenario), {
    organizationId: ORG,
    conversationId: CONVERSA,
    contactId: CONTATO,
    reason: extra.reason ?? "low_sentiment",
    origem: extra.origem ?? "sentimento",
  });
}

beforeEach(() => {
  enviar.mockReset();
  enviar.mockResolvedValue({ status: "sent", error_code: null });
});

describe("low_sentiment sem agente ativo — a frase vem do agente que o worker resolve", () => {
  it("organização com um agente publicado e frase própria: o cliente lê a frase do agente", async () => {
    const desfecho = await avisar({ agentes: [agente(AGENTE_A, FRASE_A)] });

    expect(desfecho).toEqual({ avisado: true });
    expect(corpoUnico()).toBe(FRASE_A);
  });

  it("dois agentes: a versão publicada no número da conversa vence a ordem de criação", async () => {
    await avisar({
      conversa: { active_ai_agent_id: null, channel_session_id: "sessao-1" },
      agentes: [agente(AGENTE_A, FRASE_A), agente(AGENTE_B, FRASE_B)],
      versoes: [`versao-${AGENTE_A}`],
    });

    expect(corpoUnico()).toBe(FRASE_A);
  });

  it("dois agentes sem vínculo com a conversa: sai o padrão do produto, nunca o do vizinho", async () => {
    await avisar({
      conversa: { active_ai_agent_id: null, channel_session_id: "sessao-1" },
      agentes: [agente(AGENTE_A, FRASE_A), agente(AGENTE_B, FRASE_B)],
      versoes: [],
    });

    expect(corpoUnico()).toBe(PADRAO);
  });

  it("o único agente está pausado: não é ele que fala", async () => {
    await avisar({
      agentes: [agente(AGENTE_A, FRASE_A, { paused_at: "2026-11-01T00:00:00.000Z" })],
    });

    expect(corpoUnico()).toBe(PADRAO);
  });
});

describe("active_ai_agent_id continua mandando quando o agente ainda atende", () => {
  it("id válido: a frase é a do agente grudado na conversa", async () => {
    await avisar({
      conversa: { active_ai_agent_id: AGENTE_A, channel_session_id: "sessao-1" },
      agentes: [agente(AGENTE_A, FRASE_A), agente(AGENTE_B, FRASE_B)],
      versoes: [`versao-${AGENTE_B}`],
    });

    expect(corpoUnico()).toBe(FRASE_A);
  });

  it("id apontando para agente pausado: cai para o publicado no número (régua do worker)", async () => {
    await avisar({
      conversa: { active_ai_agent_id: AGENTE_A, channel_session_id: "sessao-1" },
      agentes: [
        agente(AGENTE_A, FRASE_A, { paused_at: "2026-11-01T00:00:00.000Z" }),
        agente(AGENTE_B, FRASE_B),
      ],
      versoes: [`versao-${AGENTE_B}`],
    });

    expect(corpoUnico()).toBe(FRASE_B);
  });
});

describe("qualquer leitura que falha volta para a frase do produto", () => {
  it("erro devolvido na conversa", async () => {
    await avisar({ agentes: [agente(AGENTE_A, FRASE_A)], erroEm: "conversa" });
    expect(corpoUnico()).toBe(PADRAO);
  });

  it("conversa não encontrada: não inventa o agente único da organização", async () => {
    await avisar({ conversa: null, agentes: [agente(AGENTE_A, FRASE_A)] });
    expect(corpoUnico()).toBe(PADRAO);
  });

  it("erro devolvido nas versões: não trata como 'não há versão'", async () => {
    await avisar({
      conversa: { active_ai_agent_id: null, channel_session_id: "sessao-1" },
      agentes: [agente(AGENTE_A, FRASE_A)],
      versoes: [`versao-${AGENTE_A}`],
      erroEm: "versoes",
    });
    expect(corpoUnico()).toBe(PADRAO);
  });

  it("erro devolvido nos agentes, mesmo com a linha vinda junto", async () => {
    await avisar({ agentes: [agente(AGENTE_A, FRASE_A)], erroEm: "agentes" });
    expect(corpoUnico()).toBe(PADRAO);
  });

  it("leitura que lança exceção", async () => {
    await avisar({ agentes: [agente(AGENTE_A, FRASE_A)], lancarEm: "conversa" });
    expect(corpoUnico()).toBe(PADRAO);
  });
});

describe("fora do caminho do sentimento, nada muda", () => {
  it("MCP externo com reason low_sentiment: não herda a frase do agente local", async () => {
    await avisar({ agentes: [agente(AGENTE_A, FRASE_A)] }, { origem: "mcp_externo" });
    expect(corpoUnico()).toBe(PADRAO);
  });

  it("pedido explícito de humano sem agente ativo: comportamento de hoje", async () => {
    await avisar({ agentes: [agente(AGENTE_A, FRASE_A)] }, { reason: "requested_human" });
    expect(corpoUnico()).toBe(PADRAO_PEDIU_HUMANO);
  });
});