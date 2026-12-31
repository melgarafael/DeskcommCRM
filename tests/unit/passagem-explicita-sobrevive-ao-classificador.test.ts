/**
 * #4318 — A PASSAGEM EXPLÍCITA ENTRE AGENTES SOBREVIVE AO CLASSIFICADOR.
 *
 * ─── O defeito medido (main de hoje) ─────────────────────────────────────────
 *
 * `transferir-agente` (ação) e `transfer_to_agent` (ferramenta) gravam o agente
 * de destino e a marca da passagem: `active_agent_set_at` e
 * `active_agent_transfer_at` no MESMO instante. A igualdade dos dois carimbos é
 * o que diz ao turno "esta conversa foi passada de propósito".
 *
 * Só que o turno reescrevia `active_agent_set_at = now()` em TODA passagem pelo
 * roteador (`inbound-turn.ts`, a aderência da conversa). Resultado medido: a
 * passagem valia UM turno. No seguinte os carimbos divergiam, o classificador
 * voltava a mandar e a primeira mensagem que ele entendesse como outro assunto
 * devolvia a conversa para outro agente — a passagem de uma pessoa (ou do
 * próprio agente) desfeita por um palpite.
 *
 * ─── O que este arquivo mede ─────────────────────────────────────────────────
 *
 * A conversa é passada de propósito para `automacao` e o cliente fala, em TODO
 * turno seguinte, de um assunto que o classificador lê como `vendas` com
 * confiança alta (0,93). Os turnos são resolvidos pelo caminho de produção
 * (`resolveConversationTurn`) e a aderência é gravada pela MESMA função que o
 * turno usa (`gravarAgenteDoTurno`): nada de cópia do SQL no teste.
 *
 *  - turno 1 (o da passagem) continua atendido por `automacao`;
 *  - turnos 2, 3 e 4: `automacao` continua — a passagem não é consumida por ter
 *    havido turno;
 *  - a passagem CAI quando alguém a desfaz de propósito: outra passagem
 *    explícita (o novo destino assume, e o classificador não o derruba), o
 *    humano assume (carimbos zerados) ou o agente passado deixa de responder;
 *  - CONTROLE: sem passagem explícita, o mesmo veredito reclassifica como
 *    sempre — o roteador não vira inerte.
 *
 * SABOTAGEM que deixa este arquivo vermelho: voltar `active_agent_set_at` a
 * `now()` incondicional em `SQL_DA_ADERENCIA_DO_TURNO` (é o defeito da issue).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  destinoDoVeredito,
  passagemExplicitaPendente,
  resolveConversationTurn,
} from '@/lib/agent-engine/agent/resolve-turn-agent';
import { SQL_DA_ADERENCIA_DO_TURNO, gravarAgenteDoTurno } from '@/lib/agent-engine/agent/aderencia-da-conversa';
import { loadPublishedAgentConfigById, type PublishedAgentConfig } from '@/lib/agent-engine/agent/agent-config';
import { agenteDaCampanhaDaConversa } from '@/lib/agent-engine/agent/agente-da-campanha';
import { loadActiveRouter, type LoadedRouter } from '@/lib/agent-engine/agent/router-config';
import { transferirAgenteDaConversa } from '@/lib/agent-engine/agent/transferir-agente';

vi.mock('@/lib/agent-engine/agent/router-config', () => ({ loadActiveRouter: vi.fn() }));
vi.mock('@/lib/agent-engine/agent/agente-da-campanha', () => ({
  agenteDaCampanhaDaConversa: vi.fn(),
  agenteDaCampanhaDeEntrada: vi.fn(),
}));
vi.mock('@/lib/agent-engine/agent/agent-config', () => ({
  loadPublishedAgentConfigById: vi.fn(),
  loadPublishedAgentConfig: vi.fn(),
  escolherAgenteDoNumero: vi.fn(),
}));

const ORG = '11111111-1111-4111-8111-111111111111';
const CONTATO = '22222222-2222-4222-8222-222222222222';
const CONVERSA = '33333333-3333-4333-8333-333333333333';
const CANAL = '44444444-4444-4444-8444-444444444444';
const JOB = '55555555-5555-4555-8555-555555555555';
const ROTEADOR = '77777777-7777-4777-8777-777777777777';
const USUARIO = '99999999-9999-4999-8999-999999999999';
const AGENTE_VENDAS = 'aaaaaaaa-2222-4000-8000-000000000001';
const AGENTE_AUTOMACAO = 'aaaaaaaa-2222-4000-8000-000000000002';

function publicado(agentId: string, extra: Partial<PublishedAgentConfig> = {}): PublishedAgentConfig {
  return {
    agentId,
    versionId: `v-${agentId}`,
    agentName: agentId,
    systemPrompt: 'prompt',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    credentialId: null,
    maxSteps: 5,
    historyMessageWindow: 20,
    historyTokenWindow: 4000,
    handoffKeywords: [],
    handoffToolEnabled: false,
    proposalAiDraftEnabled: true,
    splitMessages: false,
    splitMaxChars: 900,
    inboundDebounceMs: null,
    replyMinIntervalMs: null,
    multimodalInput: false,
    casesEnabled: false,
    toolIds: [],
    knowledgeSourceIds: [],
    skillNames: null,
    activeKbVersionId: null,
    ragTopK: 5,
    ragSimilarityThreshold: 0.72,
    janelaDeAtendimento: null,
    versionCreatedBy: null,
    operatorEnabled: false,
    operatorModel: null,
    operatorToolIds: [],
    pipelineIds: [],
    agentCreatedBy: null,
    vozEnabled: false,
    vozQuando: 'espelhar',
    pausedAt: null,
    ...extra,
  } as PublishedAgentConfig;
}

function roteador(extra: Partial<LoadedRouter> = {}): LoadedRouter {
  return {
    id: ROTEADOR,
    name: 'Roteador do número',
    classifierModel: 'claude-haiku-4-5',
    classifierProvider: null,
    sticky: true,
    minConfidence: 0.6,
    fallbackAgentId: null,
    members: [
      { agentId: AGENTE_VENDAS, intentName: 'vendas', intentDescription: 'quer comprar', examples: [] },
      { agentId: AGENTE_AUTOMACAO, intentName: 'automacao', intentDescription: 'quer automatizar', examples: [] },
    ],
    ...extra,
  };
}

interface Conversa {
  status: string;
  active_ai_agent_id: string | null;
  active_intent: string | null;
  active_agent_set_at: string | null;
  active_agent_transfer_at: string | null;
}

/** Normaliza espaços/quebras para as cercas de SQL não dependerem de indentação. */
const semEspacos = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/**
 * Banco fingido com o estado da conversa. O relógio avança um segundo por
 * escrita, então "os dois carimbos no mesmo instante" e "carimbos divergentes"
 * são medíveis sem depender do relógio de parede.
 *
 * O UPDATE da aderência NÃO tem cópia aqui: quem o executa é
 * `gravarAgenteDoTurno` (produção). O dublê só aplica o que o SQL MANDA —
 * preservar `active_agent_set_at` quando o agente é o mesmo, ou reescrevê-lo
 * com `now()`. É por isso que o defeito da issue aparece neste teste: o SQL de
 * antes dizia `now()` para todo mundo.
 */
function bancoFingido() {
  let relogio = Date.UTC(2026, 11, 5, 13, 0, 0);
  const agora = () => {
    relogio += 1_000;
    return new Date(relogio).toISOString();
  };
  const conversa: Conversa = {
    status: 'open',
    active_ai_agent_id: null,
    active_intent: null,
    active_agent_set_at: null,
    active_agent_transfer_at: null,
  };
  const consultas: string[] = [];

  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      consultas.push(sql);
      const fonte = semEspacos(sql);

      // A passagem explícita: uma CTE que atualiza a conversa e insere a trilha.
      if (/^with destino as \( update conversations/i.test(fonte)) {
        conversa.active_ai_agent_id = params[2] as string;
        conversa.active_intent = params[3] as string;
        const carimbo = agora();
        conversa.active_agent_set_at = carimbo;
        conversa.active_agent_transfer_at = carimbo;
        return { rows: [], rowCount: 1 };
      }
      // A leitura que a própria passagem faz antes de escrever.
      if (/^select channel_session_id, active_ai_agent_id from conversations/i.test(fonte)) {
        return { rows: [{ channel_session_id: CANAL, active_ai_agent_id: conversa.active_ai_agent_id }] };
      }
      // A leitura do turno (sticky + marca da passagem).
      if (fonte.startsWith('select active_ai_agent_id,active_intent,active_agent_set_at,active_agent_transfer_at')) {
        return {
          rows: [{
            active_ai_agent_id: conversa.active_ai_agent_id,
            active_intent: conversa.active_intent,
            active_agent_set_at: conversa.active_agent_set_at,
            active_agent_transfer_at: conversa.active_agent_transfer_at,
          }],
        };
      }
      // A aderência da conversa ao agente — o SQL de PRODUÇÃO, vindo da função.
      if (fonte === semEspacos(SQL_DA_ADERENCIA_DO_TURNO)) {
        const agente = params[2] as string;
        const mudou = conversa.active_ai_agent_id !== agente;
        conversa.active_ai_agent_id = agente;
        conversa.active_intent = params[3] as string;
        // A preservação só acontece se o SQL pedir; `now()` cru reescreve sempre.
        const preserva = /active_agent_set_at = case when active_ai_agent_id is distinct from \$3/i.test(fonte);
        if (mudou || !preserva) conversa.active_agent_set_at = agora();
        return { rows: [], rowCount: 1 };
      }
      // O contexto curto do classificador.
      if (fonte.includes('id<>$3')) return { rows: [] };
      // A última mensagem inbound — o sinal do turno.
      if (fonte.includes("direction='inbound'")) {
        return { rows: [{ id: 'msg-1', body: 'quero automatizar meus atendimentos', type: 'text', media_url: null, media_storage_path: null, media_derived_text: null }] };
      }
      throw new Error(`pool dublê sem resposta para: ${fonte.slice(0, 120)}`);
    }),
  } as unknown as pg.Pool;

  /**
   * O passo do TURNO REAL depois de resolver (`inbound-turn.ts`): grava a
   * aderência pela função de produção, com o agente que atendeu.
   */
  const turnoAtendeu = async (agentId: string, intentName: string | null) => {
    await gravarAgenteDoTurno(pool, {
      organizationId: ORG,
      conversationId: CONVERSA,
      agentId,
      intentName,
    });
  };

  return { pool, conversa, consultas, turnoAtendeu };
}

function jevDesligado() {
  const jev = {
    estado: Promise.resolve('desligada' as const),
    escolha: Promise.resolve(null),
    modo: Promise.resolve('comparacao' as const),
    observar: vi.fn(),
  };
  return vi.fn(() => jev);
}

function depsDoTurno(classifyIntent: ReturnType<typeof vi.fn>, log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }) {
  return {
    log,
    classifyIntent,
    registrarDecisao: vi.fn(),
    carregarFatosDoCrmDoContato: vi.fn().mockResolvedValue({
      fatos: { funis: [], etiquetas: [], funisOmitidos: 0, etiquetasOmitidas: 0 }, motivo: null,
    }),
    consultarJev: jevDesligado(),
    temIaDeSempre: vi.fn().mockResolvedValue(true),
    agenteDaCampanha: vi.fn().mockResolvedValue(null),
    agenteDaCampanhaDeEntrada: vi.fn().mockResolvedValue(null),
  } as never;
}

const entradaDoTurno = {
  tenantId: ORG,
  leadId: CONTATO,
  jobId: JOB,
  conversationId: CONVERSA,
  channelSessionId: CANAL,
  inbound: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadActiveRouter).mockResolvedValue(roteador());
  vi.mocked(agenteDaCampanhaDaConversa).mockResolvedValue(null);
  vi.mocked(loadPublishedAgentConfigById).mockImplementation(async (_db, _org, id) => publicado(id!));
});

describe('#4318 — a passagem explícita sobrevive ao classificador', () => {
  it('turnos 2, 3 e 4 com outro assunto e confiança alta: quem atende continua sendo o agente PASSADO', async () => {
    const banco = bancoFingido();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    // ── turno 1: a passagem explícita, pela ação de produção ──
    await transferirAgenteDaConversa(banco.pool, {
      organizationId: ORG,
      conversationId: CONVERSA,
      agenteDestinoId: AGENTE_AUTOMACAO,
      motivo: 'pedido_do_operador',
      solicitadoPor: USUARIO,
    });
    expect(banco.conversa.active_ai_agent_id, 'a passagem não gravou o agente de destino').toBe(AGENTE_AUTOMACAO);
    expect(passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at)).toBe(true);

    // O cliente fala de OUTRO assunto em todo turno, e o classificador concorda.
    const classifyIntent = vi.fn().mockResolvedValue({ intentName: 'vendas', confidence: 0.93 });

    // ── turno 2: o primeiro depois da passagem ──
    const turno2 = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent, log));
    expect(turno2.outcome, 'o turno seguinte à passagem já não foi atendido pelo agente passado').toBe('sticky');
    expect(turno2.config?.agentId).toBe(AGENTE_AUTOMACAO);
    await banco.turnoAtendeu(turno2.config!.agentId, turno2.intentName);
    expect(
      passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at),
      'o turno consumiu a marca da passagem só por ter acontecido (active_agent_set_at reescrito com o mesmo agente)',
    ).toBe(true);

    // ── turnos 3 e 4: o classificador insiste, e continua não mandando ──
    for (const numeroDoTurno of [3, 4]) {
      const turno = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent, log));
      expect(
        turno.outcome,
        `turno ${numeroDoTurno}: o classificador desfez a passagem explícita (o roteador foi reclassificado por um turno)`,
      ).toBe('sticky');
      expect(turno.config?.agentId, `turno ${numeroDoTurno}: quem atendeu não foi o agente passado`).toBe(AGENTE_AUTOMACAO);
      await banco.turnoAtendeu(turno.config!.agentId, turno.intentName);
      expect(
        passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at),
        `turno ${numeroDoTurno}: a marca da passagem foi consumida de novo`,
      ).toBe(true);
    }

    // O classificador rodou em TODO turno: a proteção não é o classificador
    // deixando de ser chamado — é a decisão dele não desfazendo a passagem.
    expect(classifyIntent).toHaveBeenCalledTimes(3);
    expect(log.info).toHaveBeenCalledWith(
      expect.stringContaining('passagem explícita segurou o agente'),
      expect.objectContaining({ agentePassadoId: AGENTE_AUTOMACAO, intentDoClassificador: 'vendas' }),
    );
  });

  it('outra passagem explícita é o que troca o dono da conversa — e a nova passagem também sobrevive', async () => {
    const banco = bancoFingido();
    await transferirAgenteDaConversa(banco.pool, {
      organizationId: ORG, conversationId: CONVERSA, agenteDestinoId: AGENTE_AUTOMACAO,
      motivo: 'pedido_do_operador', solicitadoPor: USUARIO,
    });
    const classifyIntent = vi.fn().mockResolvedValue({ intentName: 'vendas', confidence: 0.93 });
    const turno = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent));
    await banco.turnoAtendeu(turno.config!.agentId, turno.intentName);

    // Passagem de propósito para VENDAS: agora quem manda é a nova passagem.
    await transferirAgenteDaConversa(banco.pool, {
      organizationId: ORG, conversationId: CONVERSA, agenteDestinoId: AGENTE_VENDAS,
      motivo: 'pedido_do_operador', solicitadoPor: USUARIO,
    });
    expect(banco.conversa.active_ai_agent_id).toBe(AGENTE_VENDAS);
    expect(passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at)).toBe(true);

    // O classificador lê o assunto ANTERIOR (automação) com confiança alta e
    // NÃO devolve a conversa: a passagem explícita mais recente é a de vendas.
    const classificaAutomacao = vi.fn().mockResolvedValue({ intentName: 'automacao', confidence: 0.95 });
    const depois = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classificaAutomacao));
    expect(depois.outcome).toBe('sticky');
    expect(depois.config?.agentId).toBe(AGENTE_VENDAS);
    await banco.turnoAtendeu(depois.config!.agentId, depois.intentName);
    expect(passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at)).toBe(true);
  });

  it('CONTROLE: sem passagem explícita, o mesmo veredito reclassifica — o roteador continua vivo', async () => {
    const banco = bancoFingido();
    // Sticky comum: quem escolheu foi o turno anterior, não uma pessoa.
    banco.conversa.active_ai_agent_id = AGENTE_AUTOMACAO;
    banco.conversa.active_intent = 'automacao';
    banco.conversa.active_agent_set_at = new Date(Date.UTC(2026, 11, 5, 12, 0, 0)).toISOString();
    expect(passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at)).toBe(false);

    const classifyIntent = vi.fn().mockResolvedValue({ intentName: 'vendas', confidence: 0.93 });
    const turno = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent));
    expect(turno.outcome).toBe('reclassified');
    expect(turno.config?.agentId).toBe(AGENTE_VENDAS);
  });

  it('humano assume (carimbos zerados): a passagem cai e o roteador decide de novo', async () => {
    const banco = bancoFingido();
    await transferirAgenteDaConversa(banco.pool, {
      organizationId: ORG, conversationId: CONVERSA, agenteDestinoId: AGENTE_AUTOMACAO,
      motivo: 'pedido_do_operador', solicitadoPor: USUARIO,
    });
    // O UPDATE de `human-handoff.ts` (mesmo efeito: nada de agente ativo).
    banco.conversa.active_ai_agent_id = null;
    banco.conversa.active_intent = null;
    banco.conversa.active_agent_set_at = null;
    banco.conversa.active_agent_transfer_at = null;
    expect(passagemExplicitaPendente(null, null)).toBe(false);

    const classifyIntent = vi.fn().mockResolvedValue({ intentName: 'vendas', confidence: 0.93 });
    const turno = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent));
    expect(turno.outcome).toBe('classified');
    expect(turno.config?.agentId).toBe(AGENTE_VENDAS);
  });

  it('agente passado PAUSADO: a passagem não cala a conversa — vale o classificador, e a marca cai', async () => {
    const banco = bancoFingido();
    await transferirAgenteDaConversa(banco.pool, {
      organizationId: ORG, conversationId: CONVERSA, agenteDestinoId: AGENTE_AUTOMACAO,
      motivo: 'pedido_do_operador', solicitadoPor: USUARIO,
    });
    vi.mocked(loadPublishedAgentConfigById).mockImplementation(async (_db, _org, id) =>
      publicado(id!, id === AGENTE_AUTOMACAO ? { pausedAt: '2026-12-05T12:30:00.000Z' } : {}),
    );
    const classifyIntent = vi.fn().mockResolvedValue({ intentName: 'vendas', confidence: 0.93 });

    const turno = await resolveConversationTurn(banco.pool, {} as never, entradaDoTurno, depsDoTurno(classifyIntent));
    expect(turno.outcome).toBe('reclassified');
    expect(turno.config?.agentId).toBe(AGENTE_VENDAS);
    await banco.turnoAtendeu(turno.config!.agentId, turno.intentName);
    // O agente mudou: o carimbo foi reescrito e a passagem deixou de valer.
    expect(passagemExplicitaPendente(banco.conversa.active_agent_set_at, banco.conversa.active_agent_transfer_at)).toBe(false);
  });

  it('a régua pura mantém o membro passado mesmo com veredito de outro assunto', () => {
    const r = roteador();
    const membroPassado = r.members.find((m) => m.agentId === AGENTE_AUTOMACAO)!;
    const veredito = { intentName: 'vendas', confidence: 0.93 };

    expect(destinoDoVeredito(r, membroPassado, 'automacao', veredito).outcome).toBe('reclassified');
    const comPassagem = destinoDoVeredito(r, membroPassado, 'automacao', veredito, true);
    expect(comPassagem.outcome).toBe('sticky');
    expect(comPassagem.membro?.agentId).toBe(AGENTE_AUTOMACAO);
  });

  it('a cerca: o SQL de produção não reescreve `active_agent_set_at` quando o agente é o mesmo', () => {
    const fonte = semEspacos(SQL_DA_ADERENCIA_DO_TURNO);
    // A marca da passagem depende desta comparação: sem ela o turno consome a
    // passagem e a issue volta.
    expect(fonte).toContain('active_agent_set_at = case when active_ai_agent_id is distinct from $3 then now() else active_agent_set_at end');
    // E o turno grava por ESTA função — não por uma cópia local do UPDATE.
    const turno = readFileSync(
      path.join(process.cwd(), 'lib/agent-engine/agent/inbound-turn.ts'),
      'utf8',
    );
    expect(turno).toContain('gravarAgenteDoTurno(pool, {');
    expect(turno).not.toContain('set active_ai_agent_id = $3');
  });
});
