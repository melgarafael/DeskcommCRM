/**
 * #2474 (metade do AGENTE) — o turno precisa LER a bolha citada.
 *
 * Caso real (27/11): o agente mandou os horários em bolhas separadas, a cliente
 * respondeu "esse" citando a bolha "Hoje, 15:30", e o modelo recebeu um "esse"
 * solto — escolheu o horário errado no momento da decisão de compra.
 *
 * O que estes casos medem, em ordem:
 *   1. a resposta que cita uma bolha faz o contexto do turno carregar o TEXTO dela;
 *   2. citação apontando para id que não existe (apagada, outro tenant, outra
 *      conversa) NÃO derruba o turno — segue sem a citação;
 *   3. mensagem sem citação produz contexto idêntico ao de hoje (nem um byte);
 *   4. o texto citado é truncado por tamanho e escapado (dado de fora).
 */
import { describe, expect, it, vi } from 'vitest';

import { getLeadContext, textoDoClienteNaUltimaMensagem } from '../edge/crm/get-lead-context';
import { INICIO_DA_MOLDURA_DE_MIDIA } from '../edge/crm/moldura-de-midia';
import { chegouNaJanelaDaSaudacaoAutomatica } from './human-handoff';
import {
  LIMITE_DA_CITACAO,
  MARCADOR_DA_CITACAO,
  corpoComACitacao,
  semACitacao,
  textoDaCitacao,
} from './citacao-da-bolha';

const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const CONTACT_ID = '11111111-1111-4111-8111-111111111111';
const CONVERSA_ID = '33333333-3333-4333-8333-333333333333';
const BOLHA_DO_HORARIO = '44444444-4444-4444-8444-444444444444';
const BOLHA_APAGADA = '55555555-5555-4555-8555-555555555555';

const knobs = { historyLimit: 20, maxTokens: 4000 };

interface Mundo {
  /** Linhas da janela do histórico (a query grande, com `false as fixado`). */
  historico: Array<Record<string, unknown>>;
  /** Linhas que a consulta da citada devolve (`id = any(...)`). */
  citadas?: Array<Record<string, unknown>>;
  /** Quando `true`, a consulta da citada LANÇA (banco fora, coluna ausente...). */
  citadaFalha?: boolean;
}

function linha(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: null,
    direction: 'inbound',
    type: 'text',
    body: '',
    media_url: null,
    media_storage_path: null,
    media_mime: null,
    media_derived_text: null,
    sent_at: new Date('2026-11-27T15:31:00-03:00'),
    metadata: null,
    sent_via: 'external_device',
    sent_by_user_id: null,
    sent_on_behalf_of_user_id: null,
    reply_to_message_id: null,
    fixado: false,
    ...over,
  };
}

function montarDb(mundo: Mundo) {
  const consultas: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: vi.fn(async (sql: string, params: any[]) => {
      consultas.push({ sql, params });
      if (sql.includes('from contacts')) {
        return {
          rows: [{
            name: 'Cliente', display_name: null, email: null, phone_number: '5511',
            tags: [], is_blocked: false, is_personal: false, source: 'whatsapp',
            consent: null, is_anonymized: false,
          }],
        };
      }
      if (sql.includes('crm_lead_activities')) return { rows: [] };
      if (sql.includes('id = any(')) {
        if (mundo.citadaFalha) throw new Error('relation "messages" does not exist');
        return { rows: mundo.citadas ?? [] };
      }
      if (sql.includes('from messages')) return { rows: mundo.historico };
      if (sql.includes('from demandas')) return { rows: [] };
      if (sql.includes('from crm_proposals')) return { rows: [] };
      if (sql.includes('from crm_leads')) return { rows: [] };
      throw new Error(`query não mockada: ${sql.slice(0, 80)}`);
    }),
  };
  return { db, consultas };
}

async function contextoDe(mundo: Mundo) {
  const { db, consultas } = montarDb(mundo);
  const r = await getLeadContext(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db as any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    {} as any,
    { tenantId: TENANT_ID, leadId: CONTACT_ID, conversationId: CONVERSA_ID, fuso: 'America/Sao_Paulo' },
    knobs,
  );
  if (!r.ok) throw new Error(`contexto falhou: ${r.error.code}`);
  return { mensagens: r.context.messages, consultas };
}

describe('#2474 — a bolha citada chega ao contexto do turno', () => {
  it('a cliente responde "esse" citando "Hoje, 15:30": o texto citado vai para o contexto', async () => {
    const { mensagens, consultas } = await contextoDe({
      // A query real devolve da MAIS NOVA para a mais antiga (`order by sent_at desc`);
      // `historicoComOModeloFixado` inverte. A ordem do mundo é a de baixo.
      historico: [
        linha({ id: 'a3', body: 'esse', reply_to_message_id: BOLHA_DO_HORARIO }),
        linha({ id: 'a2', direction: 'outbound', sent_via: 'ai', body: 'Amanhã, 09:00' }),
        linha({ id: 'a1', direction: 'outbound', sent_via: 'ai', body: 'Hoje, 15:30' }),
      ],
      citadas: [{
        id: BOLHA_DO_HORARIO, direction: 'outbound', type: 'text', body: 'Hoje, 15:30',
        media_url: null, media_storage_path: null, media_mime: null, media_derived_text: null,
      }],
    });

    const ultima = mensagens[mensagens.length - 1]!;
    // O defeito medido: antes do conserto esta linha era só "esse".
    expect(ultima.body).toContain('Hoje, 15:30');
    expect(ultima.body).toContain(MARCADOR_DA_CITACAO.trim());
    expect(ultima.body.endsWith('esse')).toBe(true);
    // Só a bolha citada: a outra bolha de horário não é copiada para dentro dela.
    expect(ultima.body).not.toContain('Amanhã, 09:00');
    // Uma consulta de citação, e ela é da MESMA conversa/tenant.
    const daCitacao = consultas.filter((c) => c.sql.includes('id = any('));
    expect(daCitacao).toHaveLength(1);
    expect(daCitacao[0]!.params.slice(0, 2)).toEqual([TENANT_ID, CONVERSA_ID]);
  });

  it('citação para id inexistente (apagada/outro tenant) não quebra o turno e segue sem ela', async () => {
    const { mensagens } = await contextoDe({
      historico: [
        linha({ id: 'b2', body: 'esse', reply_to_message_id: BOLHA_APAGADA }),
        linha({ id: 'b1', direction: 'outbound', sent_via: 'ai', body: 'Amanhã, 09:00' }),
      ],
      citadas: [], // a citada não existe nesta conversa/tenant — é o caso real
    });

    const ultima = mensagens[mensagens.length - 1]!;
    expect(ultima.body).toBe('esse');
    expect(ultima.body).not.toContain(MARCADOR_DA_CITACAO.trim());
  });

  it('falha da consulta da citada também não derruba o turno', async () => {
    const { mensagens } = await contextoDe({
      historico: [
        linha({ id: 'c2', body: 'esse', reply_to_message_id: BOLHA_DO_HORARIO }),
        linha({ id: 'c1', direction: 'outbound', sent_via: 'ai', body: 'Hoje, 15:30' }),
      ],
      citadaFalha: true,
    });
    expect(mensagens[mensagens.length - 1]!.body).toBe('esse');
  });

  it('mensagem sem citação: contexto IDÊNTICO ao de hoje e ZERO consulta extra', async () => {
    const semCitacao = {
      historico: [
        linha({ id: 'd2', body: 'quero marcar' }),
        linha({ id: 'd1', direction: 'outbound', sent_via: 'ai', body: 'Hoje, 15:30' }),
      ],
    };
    const { mensagens, consultas } = await contextoDe(semCitacao);
    expect(mensagens.map((m) => m.body)).toEqual(['Hoje, 15:30', 'quero marcar']);
    expect(consultas.filter((c) => c.sql.includes('id = any('))).toHaveLength(0);
  });

  it('texto citado é truncado por tamanho e escapado (não abre campo no payload)', () => {
    const enorme = 'a'.repeat(LIMITE_DA_CITACAO + 100);
    const texto = textoDaCitacao(enorme)!;
    expect(texto.length).toBe(LIMITE_DA_CITACAO + 1); // + o "…" do corte
    expect(texto.endsWith('…')).toBe(true);

    const comAspas = corpoComACitacao('esse', 'ele disse "pode ser"\nde hoje');
    expect(comAspas.startsWith(MARCADOR_DA_CITACAO)).toBe(true);
    expect(comAspas.endsWith('\nesse')).toBe(true);
    // O corpo composto volta ao que o cliente digitou, sem perder nada.
    expect(semACitacao(comAspas)).toBe('esse');
    // Sem citação, o corpo volta intacto — byte a byte.
    expect(corpoComACitacao('oi', null)).toBe('oi');
    expect(corpoComACitacao('oi', '   ')).toBe('oi');
    expect(semACitacao('oi')).toBe('oi');
  });
});

/**
 * Quem compara o corpo com o que o cliente DIGITOU tem de tirar a citação antes —
 * com ela na frente, a comparação nunca casa (ou casa a coisa errada).
 */
describe('#2474 — leitores do corpo ignoram a citação', () => {
  // Mídia já removida (anonimização zera a mídia, não o derivado): o corpo é a
  // moldura de mídia, que é derivado do sistema, não texto digitado.
  const midiaRemovida = (over: Record<string, unknown> = {}) =>
    linha({ id: 'e1', type: 'audio', body: null, media_derived_text: 'LAUDO derivado', ...over });

  it('controle: mídia removida SEM citação não passa por texto digitado', async () => {
    const { mensagens } = await contextoDe({ historico: [midiaRemovida()] });
    expect(mensagens[0]!.body.startsWith(INICIO_DA_MOLDURA_DE_MIDIA)).toBe(true);
    expect(textoDoClienteNaUltimaMensagem(mensagens)).toBe('');
  });

  it('mídia removida que CITA uma bolha também não passa por texto digitado', async () => {
    const { mensagens } = await contextoDe({
      historico: [midiaRemovida({ reply_to_message_id: BOLHA_DO_HORARIO })],
      citadas: [{
        id: BOLHA_DO_HORARIO, direction: 'outbound', type: 'text', body: 'Hoje, 15:30',
        media_url: null, media_storage_path: null, media_mime: null, media_derived_text: null,
      }],
    });
    expect(mensagens[0]!.body.startsWith(MARCADOR_DA_CITACAO)).toBe(true);
    expect(textoDoClienteNaUltimaMensagem(mensagens)).toBe('');
  });

  const corpo = 'quero falar com atendente';
  const abertura = { direction: 'outbound' as const, body: 'Olá! 1-vendas 2-suporte', sent_at: '2026-11-27T15:00:00Z' };

  it('controle: a janela da saudação automática casa a resposta sem citação', () => {
    expect(chegouNaJanelaDaSaudacaoAutomatica(corpo, [
      abertura,
      { direction: 'inbound', body: corpo, sent_at: '2026-11-27T15:00:05Z' },
    ])).toBe(true);
  });

  it('a janela da saudação automática casa a resposta que cita a abertura', () => {
    expect(chegouNaJanelaDaSaudacaoAutomatica(corpo, [
      abertura,
      { direction: 'inbound', body: corpoComACitacao(corpo, abertura.body), sent_at: '2026-11-27T15:00:05Z' },
    ])).toBe(true);
  });
});
