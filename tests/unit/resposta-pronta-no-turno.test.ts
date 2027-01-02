/**
 * A RESPOSTA PRONTA SAI COMO VEIO — a ligação no turno.
 *
 * O comportamento do módulo está em `lib/agent-engine/agent/resposta-pronta.test.ts`. Aqui se prova
 * (1) que a cadeia real não reescreve o texto fiel e (2) a fiação em `inbound-turn.ts`, pela fonte:
 * `runAgentTurn` não tem seam de envio (precedente: `send-message-manda-imagem-por-url.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { FERRAMENTAS_QUE_FALAM_COM_O_CLIENTE } from '@/lib/agent-engine/agent/fila-de-envio';
import { ENVIAR_RESPOSTA_PRONTA } from '@/lib/agent-engine/agent/resposta-pronta';
import { criarRespostaJaEntregue } from '@/lib/agent-engine/agent/parada-apos-envio';
import { chavePersistidaDoAjuste } from '@/lib/agent-engine/guardrails/ajustes-de-estilo-da-org';
import { runBeforeSend, type RunBeforeSendArgs } from '@/lib/agent-engine/guardrails/before-send';

const TEXTO = '✅ Banco A — R$ 300,00\n\nSimulação sujeita à aprovação bancária.';

async function corpoQueSai(textoFiel: boolean | undefined) {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes('org_guardrail_layers') ? [{ layer: chavePersistidaDoAjuste('sem_travessao_longo'), enabled: true }] : [],
  }));
  const pool = { query, connect: vi.fn(async () => ({ query, release: vi.fn() })) };
  let saiu = '';
  await runBeforeSend({
    pool,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    tenantId: '00000000-0000-4000-8000-000000000001',
    leadId: '00000000-0000-4000-8000-000000000002',
    jobId: '00000000-0000-4000-8000-000000000005',
    channelSessionId: '00000000-0000-4000-8000-000000000004',
    body: TEXTO,
    optedOutThisTurn: false,
    enforceInternalVocabulary: true,
    enforceCommercialRestriction: false,
    crmDailyLimit: null,
    now: new Date('2026-12-30T15:00:00.000Z'),
    gates: [],
    rng: () => 0,
    sleep: async () => {},
    ...(textoFiel === undefined ? {} : { textoFiel }),
    send: async (b: string) => {
      saiu = b;
      return { kind: 'sent' as const, idempotencyKey: 'k', messageId: 'm' };
    },
  } as unknown as RunBeforeSendArgs);
  return saiu;
}

describe('a cadeia de envio', () => {
  it('não aplica preferência de estilo ao texto fiel', async () => {
    expect(await corpoQueSai(true)).toBe(TEXTO);
  });
  it('controle: o texto comum segue passando pelo ajuste ligado', async () => {
    expect(await corpoQueSai(undefined)).not.toBe(TEXTO);
  });
});

it('a resposta entra na fila única e conta como resposta entregue', () => {
  expect(FERRAMENTAS_QUE_FALAM_COM_O_CLIENTE).toContain(ENVIAR_RESPOSTA_PRONTA);
  const entregue = criarRespostaJaEntregue({
    handoffKeywords: [],
    casoAbertoNesteTurno: () => false,
    retornoAgendadoNesteTurno: () => false,
  });
  const passo = {
    toolCalls: [{ toolName: ENVIAR_RESPOSTA_PRONTA }],
    toolResults: [{ toolName: ENVIAR_RESPOSTA_PRONTA, input: {}, output: { ok: true, status: 'enviada' } }],
  };
  expect(entregue({ steps: [passo] } as never)).toBe(true);
});

describe('a fiação no turno', () => {
  const fonte = readFileSync(join(process.cwd(), 'lib/agent-engine/agent/inbound-turn.ts'), 'utf8');

  it('texto fiel não é formatado, falado nem partido em bolhas', () => {
    expect(fonte).toContain('const textoFiel = respostaProntaDoTurno.ehTextoDaResposta(corpoDoModelo);');
    expect(fonte).toContain('const body = textoFiel ? corpoDoModelo : formatarParaWhatsApp(corpoDoModelo);');
    expect(fonte).toContain('if (textoFiel) return null;');
    expect(fonte).toContain('...(textoFiel ? { textoFiel: true } : {}),');
    expect(fonte.match(/partesDaResposta\(/g)).toHaveLength(1);
  });

  it('a imagem vai depois do texto, e a falha dela não vira falha do envio', () => {
    expect(fonte).toMatch(/textoFiel\s*\?\s*\{ legendaSeparada: true \}/);
    expect(fonte).toContain('resposta pronta: a imagem não saiu, o texto já foi');
  });

  it('a consulta é envolvida no próprio objeto: cópia perderia a marca de leitura da prévia', () => {
    const i = fonte.indexOf('if (!ehRespostaPronta(ferramenta)');
    expect(i).toBeGreaterThan(0);
    expect(fonte.slice(i, i + 400)).toMatch(/ferramenta\.execute = respostaProntaDoTurno\.envolverConsulta/);
    expect(i).toBeLessThan(fonte.indexOf('applyPreviewPolicy('));
  });

  it('o envio usa o send_message da prévia quando é prévia, e a fala comum fica guardada', () => {
    const i = fonte.indexOf('const breakerTools = wrapToolsWithBreaker(previewTools');
    const antes = fonte.slice(fonte.indexOf(': rawTools;', fonte.indexOf('applyPreviewPolicy(')), i);
    expect(antes).toContain('previewTools[ENVIAR_RESPOSTA_PRONTA]');
    expect(antes).toContain('respostaProntaDoTurno.guardarFala(');
  });

  it('a repetição é conferida por parte, na conversa carregada e no banco', () => {
    expect(fonte).toContain('chegaramTodas(partes, effectiveContext.messages');
    expect(fonte).toContain('unnest($3::text[])');
  });

  it('o núcleo não conhece nome de ferramenta nem de servidor de terceiro', () => {
    const modulo = readFileSync(join(process.cwd(), 'lib/agent-engine/agent/resposta-pronta.ts'), 'utf8');
    expect(modulo + fonte).not.toMatch(/pulse_|oferta_(texto|imagem)/);
  });

  it('o endereço da imagem não entra na evidência da conferência de promessa', () => {
    expect(fonte).toContain('registrarLeituraRemota(name, semEnderecoDaImagem(resultado))');
  });
});
