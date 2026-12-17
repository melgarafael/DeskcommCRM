/**
 * #6462 — OPÇÃO POR CONEXÃO: A CONVERSA INICIADA PELO CELULAR CRIA O NEGÓCIO
 * SÓ QUANDO O CONTATO RESPONDER.
 *
 * ═══ O pedido ═══
 *
 * Desde a #2448, a primeira fala do operador pelo celular abre o card na hora.
 * Para prospecção ativa isso enche a etapa de entrada de quem nunca respondeu.
 * A chave da #4670 (`conversa_nova_cria_negocio`) desliga TODAS as portas do
 * número, inclusive a conversa que chega pelo anúncio — não serve para número
 * misto. Esta opção vale só para a PORTA DO CELULAR:
 *
 *   - `na_hora` (padrão, e o estado de toda instalação de antes): como hoje;
 *   - `quando_responder`: a fala do operador não cria card; o card nasce pelo
 *     caminho normal de quem chega (`garantirLeadDaConversa`), na primeira
 *     mensagem do contato, com origem `whatsapp_operador` porque a conversa
 *     começou pelo operador.
 *
 * ═══ O que este arquivo mede ═══
 *
 *   1. `quando_responder` + porta do celular → nenhum `crm_leads` nasce e o
 *      motivo é próprio (`aguardando_resposta_do_contato`);
 *   2. `na_hora` (e o default) + porta do celular → cria como hoje;
 *   3. a resposta do contato (porta de entrada) com a marca
 *      `conversations.metadata.iniciada_pelo_celular` → cria com origem
 *      `whatsapp_operador`;
 *   4. a conversa RECEBIDA (anúncio, orgânico) não é afetada por nenhum dos
 *      dois valores;
 *   5. a chave principal `conversa_nova_cria_negocio` continua valendo por cima;
 *   6. o DDL nasce com `default 'na_hora'` e o CHECK do vocabulário, na
 *      migration e no espelho do baseline.
 *
 * Comando:
 *     pnpm vitest run tests/unit/conversa-pelo-celular-so-cria-quando-responder.test.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/campanhas/origem-do-lead", () => ({
  origemDeCampanhaDaConversa: vi.fn(async () => null),
  marcaDaOrigem: vi.fn(() => ({ source: "campanha", source_metadata: {} })),
}));
const { atividadeEmitida } = vi.hoisted(() => ({ atividadeEmitida: vi.fn() }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: async (_db: unknown, entrada: Record<string, unknown>) => {
    atividadeEmitida(entrada);
    return { ok: true };
  },
}));

import { ORIGEM_DO_WHATSAPP, ORIGEM_DO_WHATSAPP_OPERADOR } from "@/lib/channels/origem-do-negocio";
import { garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";

const ORG = "org-6462";
const CONTATO = "contato-6462";
const CONVERSA = "conv-6462";

const CONTATO_BASE = {
  is_blocked: false,
  is_personal: false,
  display_name: "Marina",
  name: "Marina",
  phone_number: "5511988887777",
  source: null,
  source_metadata: null,
  first_service_at: null as string | null,
  tags: [] as string[],
};

type ModoDoCelular = "na_hora" | "quando_responder";

interface Cena {
  /** Valor de `conversa_nova_cria_negocio` (chave principal, #4670). */
  ligado: boolean;
  /** Valor de `conversa_pelo_celular_cria_negocio` (#6462). */
  modo: ModoDoCelular;
  /** `conversations.metadata` — a marca de que a conversa começou pelo celular. */
  metadata: Record<string, unknown> | null;
  /** Simula banco sem a coluna nova (migration pendente). */
  semColunaNova?: boolean;
  rpcs: Array<{ nome: string; args: Record<string, unknown> }>;
  atividades: Array<Record<string, unknown>>;
}

function novaCena(parcial: Partial<Cena> = {}): Cena {
  return {
    ligado: true,
    modo: "na_hora",
    metadata: null,
    rpcs: [],
    atividades: [],
    ...parcial,
  };
}

function adminFake(c: Cena) {
  const tabela = (nome: string) => {
    const filtros: Record<string, unknown> = {};
    const chain: Record<string, unknown> = {};
    const passa = () => chain;
    chain.select = passa;
    chain.order = passa;
    chain.limit = passa;
    chain.is = passa;
    chain.eq = (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return chain;
    };
    chain.insert = (linha: Record<string, unknown>) => {
      if (nome === "crm_lead_activities") c.atividades.push(linha);
      return Promise.resolve({ data: null, error: null });
    };
    chain.maybeSingle = () => {
      if (nome === "contacts") return Promise.resolve({ data: { ...CONTATO_BASE }, error: null });
      if (nome === "conversations") {
        if (c.semColunaNova) {
          return Promise.resolve({
            data: null,
            error: {
              code: "42703",
              message: "column channel_sessions_1.conversa_pelo_celular_cria_negocio does not exist",
            },
          });
        }
        return Promise.resolve({
          data: {
            channel_session_id: "sess-6462",
            metadata: c.metadata,
            channel_sessions: {
              conversa_nova_cria_negocio: c.ligado,
              conversa_pelo_celular_cria_negocio: c.modo,
            },
          },
          error: null,
        });
      }
      if (nome === "organizations") return Promise.resolve({ data: { settings: {} }, error: null });
      if (nome === "crm_leads") return Promise.resolve({ data: null, error: null });
      if (nome === "crm_pipelines") return Promise.resolve({ data: { id: "funil-entrada", settings: {} }, error: null });
      if (nome === "crm_stages") return Promise.resolve({ data: { id: "etapa-1" }, error: null });
      return Promise.resolve({ data: null, error: null });
    };
    return chain;
  };

  return {
    from: (nome: string) => tabela(nome),
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      c.rpcs.push({ nome: fn, args: args ?? {} });
      if (fn === "fn_nascer_lead_da_conversa" || fn === "fn_nascer_lead_da_mensagem") {
        return { data: "lead-novo", error: null };
      }
      return { data: null, error: null };
    },
  } as never;
}

function dados(origem?: typeof ORIGEM_DO_WHATSAPP) {
  return {
    organizationId: ORG,
    contactId: CONTATO,
    conversationId: CONVERSA,
    nomeDoContato: "Marina",
    ...(origem ? { origem } : {}),
  };
}

function nascimentos(c: Cena) {
  return c.rpcs.filter((r) => r.nome === "fn_nascer_lead_da_conversa");
}

beforeEach(() => vi.clearAllMocks());

describe("#6462 · a porta do celular na conexão", () => {
  it("⭐ `quando_responder`: a fala do operador NÃO cria card e fica aguardando resposta", async () => {
    const c = novaCena({ modo: "quando_responder" });

    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP_OPERADOR));

    expect(r).toEqual({ criado: false, motivo: "aguardando_resposta_do_contato" });
    expect(nascimentos(c), "nenhuma RPC de nascimento pode ter sido chamada").toHaveLength(0);
    expect(c.atividades).toHaveLength(0);
  });

  it("CONTROLE: `na_hora` (o padrão) cria na hora, com a origem do operador — como desde a #2448", async () => {
    const c = novaCena({ modo: "na_hora" });

    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP_OPERADOR));

    expect(r).toMatchObject({ criado: true, pipelineId: "funil-entrada", stageId: "etapa-1" });
    expect(nascimentos(c)).toHaveLength(1);
    expect(nascimentos(c)[0]!.args).toMatchObject({ p_source: "whatsapp_operador" });
  });

  it("a chave principal DESLIGADA continua valendo por cima: nenhuma porta cria card", async () => {
    const c = novaCena({ ligado: false, modo: "quando_responder" });

    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP_OPERADOR));

    // `conexao_nao_cria_negocio`, e não o motivo de aguardar: a conexão inteira
    // está desligada, e o card nunca vai nascer neste número.
    expect(r).toEqual({ criado: false, motivo: "conexao_nao_cria_negocio" });
    expect(nascimentos(c)).toHaveLength(0);
  });

  it("CONTROLE: banco sem a coluna nova (migration pendente) cria como hoje, e não recusa", async () => {
    const c = novaCena({ semColunaNova: true });

    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP_OPERADOR));

    expect(r).toMatchObject({ criado: true });
    expect(nascimentos(c)).toHaveLength(1);
  });
});

describe("#6462 · a resposta do contato mantém a origem do operador", () => {
  it("⭐ contato responde depois da marca: o card nasce na entrada com origem `whatsapp_operador`", async () => {
    const c = novaCena({ modo: "quando_responder", metadata: { iniciada_pelo_celular: true } });

    // Porta de ENTRADA: é o contato quem responde (`ORIGEM_DO_WHATSAPP`).
    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP));

    expect(r).toMatchObject({ criado: true, pipelineId: "funil-entrada", stageId: "etapa-1" });
    expect(nascimentos(c)).toHaveLength(1);
    expect(nascimentos(c)[0]!.args).toMatchObject({ p_source: "whatsapp_operador" });
    expect(atividadeEmitida).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "primeira mensagem enviada pelo celular" }),
    );
  });

  it("CONTROLE: sem a marca, a resposta do contato nasce com a origem normal (`whatsapp`)", async () => {
    const c = novaCena({ modo: "quando_responder", metadata: null });

    const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP));

    expect(r).toMatchObject({ criado: true });
    expect(nascimentos(c)[0]!.args).toMatchObject({ p_source: "whatsapp" });
    expect(atividadeEmitida).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "primeira mensagem recebida no WhatsApp" }),
    );
  });

  it("a conversa RECEBIDA (anúncio, orgânico) não é afetada por NENHUM dos dois valores", async () => {
    for (const modo of ["na_hora", "quando_responder"] as const) {
      const c = novaCena({ modo, metadata: null });
      const r = await garantirLeadDaConversa(adminFake(c), dados(ORIGEM_DO_WHATSAPP));
      expect(r, `modo ${modo}`).toMatchObject({ criado: true });
      expect(nascimentos(c), `modo ${modo}`).toHaveLength(1);
      expect(nascimentos(c)[0]!.args, `modo ${modo}`).toMatchObject({ p_source: "whatsapp" });
    }
  });
});

describe("#6462 · o DDL nasce invisível e com o vocabulário fechado", () => {
  it("a migration e o espelho do baseline declaram o DEFAULT `na_hora` e o CHECK", () => {
    const migrations = readdirSync(join(process.cwd(), "supabase", "migrations")).filter((n) =>
      n.endsWith("_conversa_pelo_celular_quando_responder.sql"),
    );
    expect(migrations, "a migration da #6462 tem de existir, e uma só").toHaveLength(1);
    const [arquivo] = migrations;
    if (!arquivo) throw new Error("migration da #6462 não encontrada");

    const migration = readFileSync(join(process.cwd(), "supabase", "migrations", arquivo), "utf8");
    expect(migration).toMatch(
      /add column if not exists conversa_pelo_celular_cria_negocio text not null default 'na_hora';/,
    );
    expect(migration).toMatch(
      /check \(conversa_pelo_celular_cria_negocio in \('na_hora', 'quando_responder'\)\);/,
    );
    expect(migration).toMatch(/^-- manifest: \S/m);

    const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
    expect(baseline).toMatch(
      /add column if not exists conversa_pelo_celular_cria_negocio text not null default 'na_hora';/,
    );
    // O espelho fica FORA da janela do invariante `lgpd-alcanca-fichas-fundidas`
    // (mesma regra do teste da #4670).
    const janelaInicio = baseline.indexOf("-- ---- anonimizar alcança as fichas fundidas: a cascata (migration 9243)");
    const janelaFim = baseline.indexOf("-- ---- VARREDURA anon:");
    const posicao = baseline.indexOf("add column if not exists conversa_pelo_celular_cria_negocio");
    expect(posicao, "o espelho tem de estar no baseline").toBeGreaterThan(-1);
    expect(posicao < janelaInicio || posicao > janelaFim, "espelho FORA da janela do invariante").toBe(true);
  });
});
