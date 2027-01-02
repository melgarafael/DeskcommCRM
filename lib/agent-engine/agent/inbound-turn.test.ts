/**
 * A ORDEM DO `system` É DINHEIRO, NÃO ESTILO (#4668).
 *
 * O cache de prefixo dos provedores só reaproveita o começo IGUAL do pedido.
 * Enquanto o `system` abria pelo prompt do agente, cada agente diferente — e
 * cada edição do prompt de um deles — invalidava também os blocos da plataforma,
 * que são iguais para todos. Este arquivo mede a única coisa que dá para medir
 * sem provedor: o PREFIXO COMUM entre dois agentes diferentes, byte a byte.
 *
 * O que fica provado aqui:
 *   1. dois agentes com playbooks diferentes produzem o mesmo prefixo da
 *      plataforma, byte a byte, e o prefixo comum não cresce nem encolhe com o
 *      tamanho do playbook;
 *   2. o bloco por-turno (prévia, voz) vem depois de TODOS os fixos e do prompt
 *      do agente — nada volátil entra antes do breakpoint;
 *   2b. a diretiva de idioma é o ÚLTIMO bloco, em toda combinação: o texto dela
 *      fala das "regras acima", e ela corrige a língua por ser a última;
 *   3. o controle negativo: na ordem antiga (prompt na frente) o prefixo comum
 *      cai a zero. Sem ele, um teste que só olhasse "os dois começam igual"
 *      passaria com qualquer ordem em que os dois textos coincidissem por acaso.
 *
 * O que NÃO se prova aqui, e é medição de produção: `prefixo_hash` de
 * `llm_calls` (migration 9105) nunca vai coincidir entre dois agentes com
 * playbooks diferentes — ele é o sha256 do prefixo INTEIRO (ferramentas +
 * system). O que se mede em produção é `cache_read_tokens` por turno, antes e
 * depois, numa instalação com mais de um agente.
 */
import { jsonSchema, tool } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { serializeStablePrefix } from '@/lib/agent-engine/edge/llm/stable-prefix';
import { StaleServiceBoundaryError } from '@/lib/atendimento/fronteira';
import {
  AUTORIA_SYSTEM_BLOCK,
  BLOCOS_FIXOS_DA_PLATAFORMA,
  CASES_SYSTEM_BLOCK,
  TRANSPARENCIA_SYSTEM_BLOCK,
  blocoDoModoDePrevia,
  blocosDeAgendaResidentes,
  blocosDeInteresseExternoResidentes,
  blocosDoSistemaDoTurno,
  comEvidenciaDoCadastroDaAgenda,
  temFerramentaDeAgenda,
  runAgentTurn,
  type BlocosDoSistemaDoTurno,
} from './inbound-turn';
import { criarEvidenciasComerciaisDoTurno } from '../guardrails/promise/evidencias-comerciais';
import { diretivaDeIdioma } from './idioma-do-turno';
import { composeSystemPrompt } from './org-memory';
import { BLOCO_DA_RESPOSTA_FALADA } from './voz-do-turno';

const modeloFake = vi.hoisted(() => ({
  chamadas: [] as Array<{ purpose?: string; mensagens: unknown }>,
  invocouFerramenta: 0,
  textoDaResposta: "O endereço é Rua X, 10 — você prefere manhã, tarde ou noite?",
  resultadoFerramenta: null as unknown,
  aoEntrarNaCadeia: null as null | (() => void),
  respostasAgentTurn: [] as Array<Record<string, unknown>>,
}));

const casosFake = vi.hoisted(() => ({
  openCase: vi.fn(),
}));

vi.mock("./human-cases", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    openCase: casosFake.openCase,
  };
});

vi.mock("@/lib/leads/handoff-stage-move", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    moverLeadParaEtapaDeHandoff: vi.fn(async () => ({ moveu: false, motivo: "indisponivel" })),
  };
});

vi.mock("@/lib/agent-engine/edge/llm/run-model-call", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    runModelCall: vi.fn(
      async (
        _db: unknown,
        _cfg: unknown,
        input: {
          purpose?: string;
          messages: unknown;
          tools?: Record<string, { execute?: (args: unknown, opts: unknown) => Promise<unknown> }>;
        },
      ) => {
        modeloFake.chamadas.push({ purpose: input.purpose, mensagens: input.messages });
        if (input.purpose === "agent_turn") {
          const roteirizada = modeloFake.respostasAgentTurn.shift();
          if (roteirizada !== undefined) return roteirizada;
        }
        const send = input.tools?.send_message;
        if (
          input.purpose === "agent_turn" &&
          send?.execute !== undefined &&
          modeloFake.invocouFerramenta === 0
        ) {
          modeloFake.invocouFerramenta += 1;
          modeloFake.resultadoFerramenta = await send.execute(
            { body: modeloFake.textoDaResposta },
            { toolCallId: "c1", messages: [] },
          );
        }
        return {
          result: {
            text: JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "ok" }),
            finishReason: "stop",
            steps: [],
            responseMessages: [],
          },
          callId: "c1",
          provider: "fake",
          model: "fake",
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          costCents: 0,
          latencyMs: 0,
          origem: "fake",
          avisos: [],
        };
      },
    ),
  };
});

vi.mock("@/lib/agent-engine/guardrails/before-send", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    runBeforeSend: vi.fn(async (args: { body: string; send: (body: string) => Promise<unknown> }) => {
      const gancho = modeloFake.aoEntrarNaCadeia;
      if (gancho !== null) {
        modeloFake.aoEntrarNaCadeia = null;
        gancho();
      }
      const outcome = await args.send(args.body);
      return { status: "sent", outcome, trace: [] };
    }),
  };
});

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CONVERSA2 = "33333333-3333-4333-8333-333333333334";
const CANAL = "44444444-4444-4444-8444-444444444444";
const JOB = "55555555-5555-4555-8555-555555555555";
const JOB2 = "55555555-5555-4555-8555-555555555556";
const MENSAGEM = "66666666-6666-4666-8666-666666666666";
const MENSAGEM2 = "66666666-6666-4666-8666-666666666667";

const AGORA = new Date("2026-12-17T18:00:00Z");

const AGENTE = {
  agentId: "agente-1",
  versionId: "v1",
  operationMode: "automatic",
  pausedAt: null,
  systemPrompt: "persona",
  toolIds: [],
  casesEnabled: false,
  historyMessageWindow: 20,
  historyTokenWindow: 1000,
  handoffKeywords: [],
  filtroDePalavraChave: null,
  janelaDeAtendimento: null,
  splitMessages: true,
  splitMaxChars: 30,
  replyMinIntervalMs: null,
};

const LINHA_DO_CONTATO = {
  name: "Cliente",
  display_name: null,
  email: null,
  phone_number: "5511999999999",
  tags: [],
  is_blocked: false,
  is_personal: false,
  source: "whatsapp",
  consent: null,
  is_anonymized: false,
};

interface LinhaDeMensagem {
  id: string;
  conversa: string;
  direction: "inbound" | "outbound";
  type: string;
  body: string;
  created_at: Date;
  sent_at: Date;
}

interface Consulta {
  sql: string;
  params: unknown[];
}

function bancoFingido(linhas: LinhaDeMensagem[], marcas: Map<string, Date>) {
  const consultas: Consulta[] = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      consultas.push({ sql, params });
      if (sql.includes("as obsoleta")) {
        const [, conversa, jobId] = params as [string, string, string, number];
        const vista = marcas.get(jobId) ?? null;
        const daConversa = linhas.filter((l) => l.conversa === conversa);
        const outs = daConversa.filter((l) => l.direction === "outbound").map((l) => l.created_at.getTime());
        const ultimaOut = outs.length > 0 ? Math.max(...outs) : null;
        const inbounds = daConversa.filter((l) => l.direction === "inbound" && l.type !== "reaction");
        const semResposta = inbounds
          .filter((l) => ultimaOut === null || l.created_at.getTime() > ultimaOut)
          .map((l) => l.created_at.getTime());
        const pendente = semResposta.length > 0 ? Math.min(...semResposta) : null;
        const maisNova = [...inbounds].sort(
          (a, b) =>
            (b.sent_at.getTime() ?? b.created_at.getTime()) - (a.sent_at.getTime() ?? a.created_at.getTime()) ||
            b.created_at.getTime() - a.created_at.getTime(),
        )[0];
        const teto = Number(params[3]);
        const obsoleta =
          vista !== null &&
          maisNova !== undefined &&
          maisNova.created_at.getTime() > vista.getTime() &&
          pendente !== null &&
          pendente > AGORA.getTime() - teto;
        return { rows: [{ obsoleta }] };
      }
      if (/update job_queue\s+set payload = payload \|\| jsonb_build_object\('motivo_do_descarte'/.test(sql)) {
        return { rows: [] };
      }
      if (/from contacts where organization_id = \$1 and id = \$2/.test(sql)) {
        return { rows: [LINHA_DO_CONTATO] };
      }
      if (sql.includes("from messages") && sql.includes("false as fixado")) {
        const [, conversa] = params as [string, string, number, number];
        return {
          rows: linhas
            .filter((l) => l.conversa === conversa)
            .map((l) => ({
              id: l.id,
              direction: l.direction,
              type: l.type,
              body: l.body,
              media_url: null,
              media_storage_path: null,
              media_mime: null,
              media_derived_text: null,
              sent_at: l.sent_at,
              metadata: {},
              sent_via: l.direction === "outbound" ? "ai" : "external_device",
              sent_by_user_id: null,
              sent_on_behalf_of_user_id: null,
              reply_to_message_id: null,
              fixado: false,
            })),
        };
      }
      if (sql.includes("from messages") && /and id = \$3/.test(sql)) {
        const [, , id] = params as [string, string, string];
        const m = linhas.find((l) => l.id === id);
        return {
          rows: [
            {
              direction: m?.direction ?? "inbound",
              type: m?.type ?? "text",
              body: m?.body ?? "Onde fica essa clínica?",
              media_url: null,
              media_storage_path: null,
              media_mime: null,
              media_derived_text: null,
              sent_at: m?.sent_at ?? AGORA,
            },
          ],
        };
      }
      if (sql.includes("from messages") && sql.includes("media_mime")) {
        const [, , id] = params as [string, string, string];
        const m = linhas.find((l) => l.id === id);
        return {
          rows: [
            {
              direction: "inbound",
              type: "text",
              body: m?.body ?? "Onde fica essa clínica?",
              media_url: null,
              media_storage_path: null,
              media_mime: null,
              media_derived_text: null,
              sent_at: AGORA,
            },
          ],
        };
      }
      if (sql.includes("playbook_pointers")) {
        return { rows: [{ layer: "platform", version_id: "v1", content: "plataforma" }] };
      }
      return { rows: [] };
    }),
  };
  return { pool, consultas, linhas };
}

const canalFalso = {
  send: vi.fn(async () => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" })),
  sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
  capabilities: () => ({ freeform: true, media: true, audio: true }),
  costPerMessage: () => ({ currency: "BRL", cents: 0 }),
};

function jobDoTurno(id: string, mensagemId: string, vista: Date) {
  return {
    id,
    organization_id: ORG,
    contact_id: CONTATO,
    kind: "inbound_turn",
    payload: { inbound_message_id: mensagemId, ultima_inbound_vista_em: vista.toISOString() },
    attempts: 1,
    claimed_by: "w",
    claimed_at: AGORA,
    locked_by: "w",
    claim_acquired_at: "2026-12-17 17:59:40.123456+00",
    created_at: new Date(AGORA.getTime() - 60_000),
  };
}

async function rodarTurno(
  banco: ReturnType<typeof bancoFingido>,
  job: ReturnType<typeof jobDoTurno>,
  conversa = CONVERSA,
  agente: Partial<typeof AGENTE> = {},
) {
  const aberturas: string[] = [];
  await runAgentTurn(
    {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      llmCfg: {},
      crmCfg: {},
      knobs: {
        maxSteps: 8,
        historyLimit: 10,
        maxContextTokens: 1000,
        notesIndexMaxTokens: 500,
        queuedRetryDelayMs: 1000,
        respostaObsoletaTetoMs: 120_000,
        breaker: {
          exactFailureWarn: 2,
          exactFailureBlock: 5,
          sameToolFailureWarn: 3,
          sameToolFailureHalt: 8,
          noProgressWarn: 3,
          noProgressBlock: 5,
        },
      },
      clock: () => AGORA,
      channel: () => canalFalso,
      sleep: async () => {},
    } as never,
    job as never,
    banco.pool as never,
    { workerId: "w" },
    {
      resolvedAgent: {
        config: { ...AGENTE, ...agente },
        routerId: null,
        intentName: null,
        confidence: null,
        outcome: "default",
      },
      channelSessionId: CANAL,
      conversationId: conversa,
      inboundMessageId: job.payload.inbound_message_id,
      buildOpening: (args: { context?: { messages?: Array<{ body?: string | null }> } }) => {
        const texto = (args.context?.messages ?? [])
          .map((m) => m.body ?? "")
          .filter((b) => b.length > 0)
          .join("\n");
        aberturas.push(texto);
        return texto;
      },
    } as never,
  );
  return aberturas;
}

function mensagem(id: string, body: string, segundosAtras: number, conversa = CONVERSA): LinhaDeMensagem {
  const quando = new Date(AGORA.getTime() - segundosAtras * 1000);
  return {
    id,
    conversa,
    direction: "inbound",
    type: "text",
    body,
    created_at: quando,
    sent_at: quando,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  modeloFake.chamadas.length = 0;
  modeloFake.invocouFerramenta = 0;
  modeloFake.resultadoFerramenta = null;
  modeloFake.aoEntrarNaCadeia = null;
  modeloFake.respostasAgentTurn.length = 0;
  casosFake.openCase.mockReset();
  canalFalso.send.mockClear();
});

/** Resposta do dublê de `runModelCall` (mesmo formato do retorno padrão). */
function respostaDoModelo(result: Record<string, unknown>) {
  return {
    result,
    callId: "c1",
    provider: "fake",
    model: "fake",
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    costCents: 0,
    latencyMs: 0,
    origem: "fake",
    avisos: [],
  };
}

/** Turno que gastou todos os passos só em ferramentas, sem `send_message`. */
function passosNoTeto(quantidade: number) {
  return respostaDoModelo({
    text: "",
    finishReason: "tool-calls",
    steps: Array.from({ length: quantidade }, () => ({})),
    responseMessages: [],
  });
}

describe("turno e correção no teto sem envio com openCase na fronteira obsoleta (#6470)", () => {
  it("repete openCase UMA vez quando ele lança service_boundary_stale e abre o caso", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    casosFake.openCase
      .mockRejectedValueOnce(new StaleServiceBoundaryError())
      .mockResolvedValueOnce({ ok: true, caseId: "caso-6470" });
    // 1ª chamada: turno usa os 8 passos; 2ª: correção usa os 6 passos — nenhuma envia.
    modeloFake.respostasAgentTurn.push(passosNoTeto(8), passosNoTeto(6));

    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!), CONVERSA, {
      casesEnabled: true,
    });

    expect(casosFake.openCase).toHaveBeenCalledTimes(2);
    expect(canalFalso.send).not.toHaveBeenCalled();
    // O caso abriu na repetição: não vira aviso de "caso não abriu".
    expect(
      banco.consultas.filter((c) => c.sql.includes("insert into agent_inbox_items")),
    ).toHaveLength(0);
  });

  it("se a repetição também falhar, a Central recebe o aviso do turno mudo", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    casosFake.openCase
      .mockRejectedValueOnce(new Error("service_boundary_stale"))
      .mockRejectedValueOnce(new Error("service_boundary_stale"));
    modeloFake.respostasAgentTurn.push(passosNoTeto(8), passosNoTeto(6));

    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!), CONVERSA, {
      casesEnabled: true,
    });

    expect(casosFake.openCase).toHaveBeenCalledTimes(2);
    const avisos = banco.consultas.filter((c) => c.sql.includes("insert into agent_inbox_items"));
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.params[1]).toBe("other");
    expect(avisos[0]?.params[5]).toBe("conversation");
    expect(avisos[0]?.params[6]).toBe(CONVERSA);
  });
});

describe("o turno em voo descarta antes da 1ª bolha quando o cliente escreve de novo (#6477)", () => {
  it("inbound novo durante a cadeia descarta antes da 1a bolha e o turno novo responde tudo", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const m2 = mensagem(MENSAGEM2, "Ponto de referência", 5);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    modeloFake.aoEntrarNaCadeia = () => {
      banco.linhas.push(m2);
    };
    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!));
    expect(modeloFake.invocouFerramenta).toBe(1);
    expect(canalFalso.send).not.toHaveBeenCalled();
    const upd = banco.consultas.filter((c) => c.sql.includes("motivo_do_descarte"));
    expect(upd).toHaveLength(1);
    expect(upd[0]?.params).toEqual([ORG, JOB, "resposta_obsoleta"]);
    expect(modeloFake.resultadoFerramenta).toMatchObject({ ok: false, error: { code: "resposta_obsoleta" } });

    // Job mais novo: lê a conversa inteira e responde, sem descarte.
    modeloFake.invocouFerramenta = 0;
    modeloFake.chamadas.length = 0;
    canalFalso.send.mockClear();
    marcas.set(JOB2, new Date(AGORA.getTime() - 1_000));
    const aberturas = await rodarTurno(banco, jobDoTurno(JOB2, MENSAGEM2, marcas.get(JOB2)!));
    expect(canalFalso.send.mock.calls.length).toBeGreaterThan(0);
    expect(aberturas[0]).toContain("Onde fica essa clínica?");
    expect(aberturas[0]).toContain("Ponto de referência");
  });

  it("sem inbound novo, envia normalmente", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!));
    // Com split ligado a resposta curta ainda sai em mais de uma bolha.
    expect(canalFalso.send.mock.calls.length).toBeGreaterThan(1);
    expect(banco.consultas.filter((c) => c.sql.includes("motivo_do_descarte"))).toHaveLength(0);
  });

  it("inbound novo DEPOIS da 1a bolha nao corta a resposta ao meio", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const m2 = mensagem(MENSAGEM2, "Ponto de referência", 5);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    // O cliente escreve logo depois de a 1a bolha sair: a resposta já começou.
    canalFalso.send.mockImplementationOnce(async () => {
      banco.linhas.push(m2);
      return { kind: "sent" as const, idempotencyKey: "k", messageId: "m" };
    });
    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!));
    expect(canalFalso.send.mock.calls.length).toBeGreaterThan(1);
    expect(banco.consultas.filter((c) => c.sql.includes("motivo_do_descarte"))).toHaveLength(0);
  });

  it("inbound de outra conversa nao descarta", async () => {
    const m1 = mensagem(MENSAGEM, "Onde fica essa clínica?", 60);
    const mOutra = mensagem(MENSAGEM2, "Oi, quero marcar", 5, CONVERSA2);
    const marcas = new Map<string, Date>([[JOB, new Date(AGORA.getTime() - 30_000)]]);
    const banco = bancoFingido([m1], marcas);
    modeloFake.aoEntrarNaCadeia = () => {
      banco.linhas.push(mOutra);
    };
    await rodarTurno(banco, jobDoTurno(JOB, MENSAGEM, marcas.get(JOB)!));
    expect(canalFalso.send.mock.calls.length).toBeGreaterThan(0);
  });
});

/** Ferramentas de agenda: as que ligam os dois blocos residentes condicionais. */
const FERRAMENTAS = ['crm_find_free_slots', 'crm_list_event_types', 'crm_book_appointment'];

/** O pedaço do `system` que é igual para todo agente desta instalação. */
function prefixoDaPlataforma(): string {
  return [
    TRANSPARENCIA_SYSTEM_BLOCK,
    AUTORIA_SYSTEM_BLOCK,
    CASES_SYSTEM_BLOCK,
    ...blocosDeAgendaResidentes(FERRAMENTAS),
  ].join('\n\n');
}

function blocosDoAgente(playbook: string, extra: Partial<BlocosDoSistemaDoTurno> = {}): string[] {
  return blocosDoSistemaDoTurno({
    promptDoAgente: composeSystemPrompt({
      playbookPrompt: playbook,
      orgMemoryBlock: '',
      skillIndex: '',
    }),
    casosLigados: true,
    toolIds: FERRAMENTAS,
    previewKind: null,
    idioma: 'pt-BR',
    blocoDaVoz: null,
    ...extra,
  });
}

function systemDoAgente(playbook: string, extra: Partial<BlocosDoSistemaDoTurno> = {}): string {
  return blocosDoAgente(playbook, extra).join('\n\n');
}

/** O maior começo idêntico entre dois textos — a régua do cache de prefixo. */
function prefixoComum(a: string, b: string): string {
  const limite = Math.min(a.length, b.length);
  let fim = 0;
  while (fim < limite && a[fim] === b[fim]) fim++;
  return a.slice(0, fim);
}

const CARLOS =
  '## Tom de voz\nFale como um vendedor animado, sem exagero.\n' +
  '## O que você faz\nApresente o catálogo e feche a venda com data de entrega.\n' +
  '## Limites\nNunca dê desconto acima de dez por cento sem aprovação.';
const CLARA =
  '## Quem você é\nVocê é a Clara, da Loja Exemplo. Atenda em português, com frases curtas.\n' +
  '## O que você faz\nTire dúvidas de preço, prazo e troca.';
const BRUNO =
  '## Identidade\nVocê é o Bruno, do Suporte Técnico. Fale como um técnico paciente.\n' +
  '## O que você faz\nAbra chamado, peça o número de série e devolva o diagnóstico.\n' +
  '## Regras\nNunca prometa prazo de conserto sem chamado aberto.';

describe('o prefixo do `system` entre dois agentes (#4668)', () => {
  it('dois agentes com playbooks diferentes começam pelos MESMOS bytes da plataforma', () => {
    const clara = systemDoAgente(CLARA);
    const bruno = systemDoAgente(BRUNO);

    // Controle: os dois `system` são diferentes (o teste não está medindo texto igual).
    expect(clara).not.toBe(bruno);

    const comum = prefixoComum(clara, bruno);
    // O bloco da plataforma inteiro está no comum, byte a byte.
    expect(comum.slice(0, prefixoDaPlataforma().length)).toBe(prefixoDaPlataforma());
    expect(clara.startsWith(prefixoDaPlataforma())).toBe(true);
    expect(bruno.startsWith(prefixoDaPlataforma())).toBe(true);
    // Depois dele só sobra o separador do `join` e o `## ` que todo playbook
    // tem no começo do título — nenhum byte do TEXTO do agente.
    expect(comum.length - prefixoDaPlataforma().length).toBeLessThanOrEqual(5);
  });

  it('o prefixo comum não depende do tamanho nem do conteúdo do playbook', () => {
    const clara = systemDoAgente(CLARA);
    const bruno = systemDoAgente(BRUNO);
    const carlosLongo = systemDoAgente(CARLOS.repeat(8));

    // Textos de tamanhos e assuntos diferentes: o comum tem o fixo inteiro e
    // não cresce com o playbook.
    const comum = (a: string, b: string): string => prefixoComum(a, b).slice(0, prefixoDaPlataforma().length);
    expect(comum(clara, bruno)).toBe(prefixoDaPlataforma());
    expect(comum(bruno, carlosLongo)).toBe(prefixoDaPlataforma());
    expect(comum(clara, carlosLongo)).toBe(prefixoDaPlataforma());
    expect(prefixoComum(clara, bruno).length - prefixoDaPlataforma().length).toBeLessThanOrEqual(5);

    // Agente sem prompt (array com string vazia): o fixo continua inteiro na
    // frente — o que sobra depois dele é o separador do `join`.
    const vazio = systemDoAgente('');
    expect(prefixoComum(vazio, clara).startsWith(prefixoDaPlataforma())).toBe(true);
    expect(prefixoComum(vazio, clara).length - prefixoDaPlataforma().length).toBeLessThanOrEqual(2);
  });

  it('o prefixo comum é o mesmo com as mesmas ferramentas, e a faixa fixa é a mesma nos dois', () => {
    const clara = blocosDoAgente(CLARA);
    const bruno = blocosDoAgente(BRUNO);
    // Os blocos da plataforma ocupam as MESMAS posições nos dois agentes.
    expect(clara.slice(0, BLOCOS_FIXOS_DA_PLATAFORMA.length)).toEqual([...BLOCOS_FIXOS_DA_PLATAFORMA]);
    expect(bruno.slice(0, BLOCOS_FIXOS_DA_PLATAFORMA.length)).toEqual([...BLOCOS_FIXOS_DA_PLATAFORMA]);
  });

  it('controle negativo: na ordem ANTIGA (prompt na frente) só sobra o "## " do título', () => {
    const antigo = (playbook: string): string => [playbook, prefixoDaPlataforma()].join('\n\n');
    // Sem a reordenação o comum para no primeiro caractere em que os dois
    // playbooks divergem — aqui, no título da seção. É a medida que discrimina:
    // com o fixo na frente o comum é o bloco inteiro; com o prompt na frente,
    // são 3 bytes.
    expect(prefixoComum(antigo(CLARA), antigo(BRUNO))).toBe('## ');
  });
});

describe('o que muda por turno fica no FIM (#4668)', () => {
  it('prévia e voz vêm depois de todos os fixos e do prompt do agente', () => {
    const blocos = blocosDoAgente(CLARA, {
      previewKind: 'assisted',
      blocoDaVoz: BLOCO_DA_RESPOSTA_FALADA,
    });
    const prompt = composeSystemPrompt({ playbookPrompt: CLARA, orgMemoryBlock: '', skillIndex: '' });

    const posicaoPrompt = blocos.indexOf(prompt);
    const posicaoPrevia = blocos.indexOf(blocoDoModoDePrevia('assisted'));
    const posicaoVoz = blocos.indexOf(BLOCO_DA_RESPOSTA_FALADA);

    expect(posicaoPrompt).toBeGreaterThan(-1);
    // Por-turno depois do prompt do agente (que é a última faixa por-agente).
    expect(posicaoPrevia).toBeGreaterThan(posicaoPrompt);
    expect(posicaoVoz).toBeGreaterThan(posicaoPrompt);
    // E são os últimos blocos, nesta ordem — só a diretiva de idioma vem depois.
    expect(blocos.slice(-3)).toEqual([
      blocoDoModoDePrevia('assisted'),
      BLOCO_DA_RESPOSTA_FALADA,
      diretivaDeIdioma('pt-BR'),
    ]);
  });

  it('a diretiva de idioma é o ÚLTIMO bloco em toda combinação de prévia, voz, casos e ferramentas', () => {
    // O texto dela diz "mesmo que as regras ACIMA estejam em português": só é
    // verdade se todo o resto estiver acima. Antes de qualquer outro bloco, ela
    // mentiria.
    for (const idioma of ['pt-BR', 'es'] as const)
      for (const previewKind of [null, 'sandbox', 'assisted'] as const)
        for (const blocoDaVoz of [null, BLOCO_DA_RESPOSTA_FALADA])
          for (const casosLigados of [false, true])
            for (const toolIds of [[], FERRAMENTAS, ['crm_consultar_receita']]) {
              const blocos = blocosDoSistemaDoTurno({
                promptDoAgente: 'P',
                casosLigados,
                toolIds,
                previewKind,
                idioma,
                blocoDaVoz,
              });
              expect(blocos.at(-1)).toBe(diretivaDeIdioma(idioma));
              expect(blocos.filter((b) => b === diretivaDeIdioma(idioma))).toHaveLength(1);
            }
  });

  it('a ordem completa: plataforma → agente → turno → diretiva de idioma', () => {
    const prompt = composeSystemPrompt({ playbookPrompt: CLARA, orgMemoryBlock: '', skillIndex: '' });
    const blocos = blocosDoSistemaDoTurno({
      promptDoAgente: prompt,
      casosLigados: true,
      toolIds: FERRAMENTAS,
      previewKind: 'sandbox',
      idioma: 'es',
      blocoDaVoz: BLOCO_DA_RESPOSTA_FALADA,
    });

    expect(blocos).toEqual([
      TRANSPARENCIA_SYSTEM_BLOCK,
      AUTORIA_SYSTEM_BLOCK,
      CASES_SYSTEM_BLOCK,
      // O bloco da agenda é o ÚNICO residente composto ramo a ramo (#4260):
      // nasce já no idioma do turno, então a expectativa acompanha o `es`.
      ...blocosDeAgendaResidentes(FERRAMENTAS, 'es'),
      prompt,
      blocoDoModoDePrevia('sandbox'),
      BLOCO_DA_RESPOSTA_FALADA,
      diretivaDeIdioma('es'),
    ]);
  });

  it('o interesse no banco externo (#3328) entra na faixa por-agente, antes do prompt', () => {
    const toolIds = ['crm_consultar_receita', 'crm_create_lead'];
    const blocos = blocosDoSistemaDoTurno({
      promptDoAgente: 'P',
      casosLigados: false,
      toolIds,
      previewKind: 'sandbox',
      idioma: 'pt-BR',
      blocoDaVoz: null,
    });
    expect(blocosDeInteresseExternoResidentes(toolIds)).toHaveLength(1);
    expect(blocos).toEqual([
      TRANSPARENCIA_SYSTEM_BLOCK,
      AUTORIA_SYSTEM_BLOCK,
      ...blocosDeInteresseExternoResidentes(toolIds),
      'P',
      blocoDoModoDePrevia('sandbox'),
      diretivaDeIdioma('pt-BR'),
    ]);
  });

  it('agente sem features não recebe bloco condicional nenhum, e o prompt dele continua depois dos fixos', () => {
    const blocos = blocosDoSistemaDoTurno({
      promptDoAgente: 'P',
      casosLigados: false,
      toolIds: [],
      previewKind: null,
      idioma: 'pt-BR',
      blocoDaVoz: null,
    });
    expect(blocos).toEqual([TRANSPARENCIA_SYSTEM_BLOCK, AUTORIA_SYSTEM_BLOCK, 'P', diretivaDeIdioma('pt-BR')]);
  });
});

describe('no pedido que o provedor recebe (serialização canônica)', () => {
  /** As mesmas ferramentas para os dois agentes: o cache casa por prefixo de bytes. */
  const ferramentas = {
    salvar_nota: tool({
      description: 'Salva uma nota sobre o lead.',
      inputSchema: jsonSchema({
        type: 'object',
        properties: { texto: { type: 'string' } },
        required: ['texto'],
        additionalProperties: false,
      }),
    }),
  };

  it('o prefixo comum cobre ferramentas + rótulo do sistema + blocos da plataforma', async () => {
    const clara = await serializeStablePrefix({ system: systemDoAgente(CLARA), tools: ferramentas });
    const bruno = await serializeStablePrefix({ system: systemDoAgente(BRUNO), tools: ferramentas });
    const soPlataforma = await serializeStablePrefix({
      system: prefixoDaPlataforma(),
      tools: ferramentas,
    });

    const comum = prefixoComum(clara, bruno);
    expect(comum.startsWith(soPlataforma)).toBe(true);
    // A continuação depois do bloco fixo é o separador do `join` + o `## ` do
    // título — nenhum byte de TEXTO do agente entra antes do fim do prefixo.
    expect(comum.length - soPlataforma.length).toBeLessThanOrEqual(5);
    expect(comum).toContain('=== system ===');
  });
});

/**
 * #4927 — a duração do tipo de atendimento ("a consulta dura 1h30") vem de
 * `crm_list_event_types`, que fica fora de `AGENDA_TOOL_NAMES`. Sem o ramo
 * próprio no loop das tools MCP, o retorno nunca chegava à conferência de
 * promessa e a frase seguia vetada em produção.
 */
describe('o cadastro da agenda vira evidência do turno (#4927)', () => {
  const TIPOS = { tipos: [{ nome: 'Consulta', slug: 'consulta', duracao_minutos: 90 }] };

  it('o retorno de crm_list_event_types chega à evidência com a duração falada', async () => {
    const evidencias = criarEvidenciasComerciaisDoTurno([]);
    const descartes: number[][] = [];
    const embrulhada = comEvidenciaDoCadastroDaAgenda(
      'crm_list_event_types',
      { execute: async () => TIPOS },
      evidencias,
      (t) => descartes.push(t),
    );
    expect(embrulhada).not.toBeNull();
    // O modelo recebe o retorno intacto.
    expect(await (embrulhada!.execute as () => Promise<unknown>)()).toBe(TIPOS);
    const conteudos = evidencias.ler('a consulta dura 1h30').map((e) => e.conteudo);
    expect(conteudos.some((c) => c.includes('90 minutos (1h30)'))).toBe(true);
    expect(descartes).toEqual([]);
  });

  it('não é ramo das tools que checam a agenda, e listar os tipos não arma o agendaStallGate', () => {
    const evidencias = criarEvidenciasComerciaisDoTurno([]);
    const tool = { execute: async () => ({}) };
    expect(comEvidenciaDoCadastroDaAgenda('crm_find_free_slots', tool, evidencias, () => {})).toBeNull();
    expect(comEvidenciaDoCadastroDaAgenda('crm_list_event_types', {}, evidencias, () => {})).toBeNull();
    expect(temFerramentaDeAgenda(['crm_list_event_types'])).toBe(false);
  });
});
