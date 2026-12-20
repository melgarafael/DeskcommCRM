import { expect, it, vi } from 'vitest';
import type pg from 'pg';

import { TIPOS_DERIVAVEIS } from '@/lib/messaging/media/derivable';
import { ANCORA_ISO_8601, LOTE_DE_REABERTURA } from '@/lib/messaging/media/leitura-adiada';

import { drainTick } from './drain';
import { CHAVE_PENDENCIA_NA_PAUSA } from '@/lib/escalacao/pendencia-na-pausa';

// O acordar é observado por dublê: o que este arquivo prova é QUE o drain do
// turno acorda o laço do event_log no ponto certo, não a mecânica do sinal (ela
// tem teste próprio, com relógio falso, em `tests/unit/sinal-de-trabalho-do-laco`).
const { acordarLacoDeEventLog } = vi.hoisted(() => ({ acordarLacoDeEventLog: vi.fn() }));
vi.mock('@/lib/event-log/sinal-de-trabalho', () => ({ acordarLacoDeEventLog }));

const knobs = { batchSize: 10, intervalMs: 0, idleIntervalMs: 0, debounceMs: 0, reapTimeoutMs: 60000 };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
const event = {
  id: 'e1', organization_id: 'org1', attempts: 1,
  payload: {
    conversation_id: '11111111-1111-4111-8111-111111111111',
    contact_id: '22222222-2222-4222-8222-222222222222',
    channel_session_id: '33333333-3333-4333-8333-333333333333',
    inbound_message_id: '44444444-4444-4444-8444-444444444444',
  },
};

it('org em ai_dispatch_mode=external: evento vira done SEM enfileirar job', async () => {
  const calls: string[] = [];
  const query = vi.fn().mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('returning e.id')) return { rows: [event] };            // claim
    if (sql.includes("ai_dispatch_mode")) return { rows: [{ mode: 'external', status: 'active' }] }; // guard
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    return { rows: [] };                                                      // reaper / done
  });
  await drainTick({ query } as unknown as pg.Pool, knobs, log);
  // o guard TEM que consultar o modo (garante FAIL antes da implementação)...
  expect(calls.some((s) => s.includes('ai_dispatch_mode'))).toBe(true);
  // ...e nenhum job pode ser enfileirado (enqueueJob nunca roda).
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it('org não operante: evento vira done SEM job, antes de qualquer outra consulta', async () => {
  const calls: string[] = [];
  const query = vi.fn().mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('returning e.id')) return { rows: [event] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'suspended' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    return { rows: [] };
  });
  await drainTick({ query } as unknown as pg.Pool, knobs, log);
  expect(calls.find((s) => s.includes('ai_dispatch_mode'))).toMatch(/\bstatus\b/);
  expect(calls.some((s) => s.includes('is_group')), 'parou antes de ler a conversa').toBe(false);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

/**
 * Áudio: o turno não pode ser despachado antes de a transcrição existir.
 *
 * Defeito de origem, medido em VPS: o dispatch saía no mesmo instante em que a
 * mensagem chegava (20:24:22) e a derivação da mídia só era pedida depois
 * (20:25:03). O cliente recebia "recebi seu áudio, mas não consigo ouvi-lo"
 * segundos ANTES de a transcrição ficar pronta.
 */
const eventoDeAudio = (criadoHaMs: number) => ({
  ...event,
  created_at: new Date(Date.now() - criadoHaMs).toISOString(),
});

function poolFalso(
  msgRow: { type: string; media_derived_status: string | null; quando?: string },
  calls: string[],
  capacidade: { tem_agente: boolean; tem_roteador: boolean } = { tem_agente: true, tem_roteador: false },
  reabertura: { rows: unknown[] } | Error = { rows: [] },
  params: unknown[][] = [],
  /** A versão publicada do dono da conversa (`active_ai_agent_id`); ausente = sem dono. */
  agente?: Record<string, unknown>,
  /** `haLeitorDaDescricao`: a empresa tem quem veja a foto (outro agente, token...). */
  temLeitor = true,
) {
  const query = vi.fn().mockImplementation((sql: string, p?: unknown[]) => {
    calls.push(sql);
    params.push(p ?? []);
    if (sql.includes('as tem_leitor')) return { rows: [{ settings: {}, tem_leitor: temLeitor }] };
    if (agente && sql.includes('select active_ai_agent_id')) return { rows: [{ active_ai_agent_id: 'ag1', contact_id: null }] };
    if (agente && sql.includes('a.published_version_id') && sql.includes('a.id = $2')) return { rows: [agente] };
    if (sql.includes('returning e.id')) return { rows: [eventoDeAudio(Number(process.env.__ESPERA__ ?? 0))] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [capacidade] };
    // A reabertura da foto adiada também cita `media_derived_status` (ela o
    // zera): o ramo dela vem ANTES, senão a consulta de espera e a reabertura
    // seriam respondidas pela mesma linha falsa.
    if (sql.includes('derivacao_adiada')) {
      if (reabertura instanceof Error) throw reabertura;
      return reabertura;
    }
    // A consulta real filtra por TIPOS_DERIVAVEIS — linha de texto não entra. O
    // falso banco precisa recusá-la também, senão devolveria um texto para uma
    // pergunta que o Postgres nunca responderia, e o teste passaria por engano.
    //
    // A idade da mídia acompanha a do evento nos testes: o caso medido é o do
    // LOTE (foto + texto chegando juntos), onde as duas têm a mesma idade.
    if (sql.includes('media_derived_status')) {
      // Os tipos esperados vêm do PARÂMETRO, como no Postgres.
      const tipos = (p?.[2] as string[] | undefined) ?? [...TIPOS_DERIVAVEIS];
      if (!tipos.includes(msgRow.type)) return { rows: [] };
      const quando =
        msgRow.quando ?? new Date(Date.now() - Number(process.env.__ESPERA__ ?? 0)).toISOString();
      return { rows: [{ ...msgRow, quando }] };
    }
    return { rows: [] };
  });
  return { query } as unknown as pg.Pool;
}

it('áudio ainda sem transcrição: turno é ADIADO, sem enfileirar job', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '1000'; // chegou há 1s — dentro do teto
  await drainTick(poolFalso({ type: 'audio', media_derived_status: null }, calls), knobs, log);
  expect(calls.some((s) => /as\s+quando/.test(s))).toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'pending'") && s.includes('next_attempt_at'))).toBe(true);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(false);
});

it('áudio ainda sem transcrição ACORDA o laço do event_log — o teste é o primeiro que o recuo de 60s punia', async () => {
  // Sem este acordar, o laço que roda persist→derive dorme até 60s e o turno
  // paga o teto do recuo inteiro antes da primeira resposta; 60+86s de um áudio
  // lento estoura o teto de 120s e o cliente ouve "não consegui ouvir".
  acordarLacoDeEventLog.mockClear();
  process.env.__ESPERA__ = '1000';
  await drainTick(poolFalso({ type: 'audio', media_derived_status: null }, []), knobs, log);
  expect(acordarLacoDeEventLog).toHaveBeenCalledOnce();
});

it('áudio JÁ transcrito NÃO acorda o laço — não há derivação pendente', async () => {
  acordarLacoDeEventLog.mockClear();
  process.env.__ESPERA__ = '1000';
  await drainTick(poolFalso({ type: 'audio', media_derived_status: 'ready' }, []), knobs, log);
  expect(acordarLacoDeEventLog).not.toHaveBeenCalled();
});

it('derivação travada além do teto NÃO acorda o laço — o turno já seguiu sem o texto', async () => {
  acordarLacoDeEventLog.mockClear();
  process.env.__ESPERA__ = '150000';
  await drainTick(poolFalso({ type: 'audio', media_derived_status: null }, []), knobs, log);
  expect(acordarLacoDeEventLog).not.toHaveBeenCalled();
});

it('áudio JÁ transcrito: turno segue normalmente', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '1000';
  await drainTick(poolFalso({ type: 'audio', media_derived_status: 'ready' }, calls), knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it('derivação travada além do teto: segue SEM o texto em vez de deixar o cliente esperando', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '150000'; // 150s — muito além do teto de 120s
  await drainTick(poolFalso({ type: 'audio', media_derived_status: null }, calls), knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

/**
 * O caso que a espera antiga perdia: FOTO + TEXTO em mensagens separadas.
 *
 * O cliente manda o comprovante e escreve "já paguei, e vocês estão me
 * cobrando". A evidência e a alegação chegam em DUAS mensagens, e o turno
 * dispara pela segunda (texto, não derivável). Enquanto a espera olhava só a
 * mensagem que disparou o evento, o turno seguia sem a visão da foto e o agente
 * respondia "me conta o que você mandou" sobre um comprovante que o próprio
 * sistema tinha acabado de ler.
 *
 * Medido em VPS, 24/09/2026: foto 13:28:16 · texto 13:28:19 · turno enfileirado
 * 13:28:28 · derivação concluída 13:28:35.
 */
it('foto + pergunta em texto: a espera da mídia olha a CONVERSA, não o id do evento', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '1000';
  // A mídia pendente é a FOTO; o evento veio do TEXTO que chegou depois dela.
  await drainTick(poolFalso({ type: 'image', media_derived_status: null }, calls), knobs, log);

  const consultaDeMidia = calls.find((s) => /as\s+quando/.test(s) && s.includes('conversation_id'));
  expect(consultaDeMidia, 'a espera precisa consultar a conversa').toBeDefined();
  // O recorte por id de mensagem era o defeito: ele ignora a foto que chegou
  // antes do texto que disparou o evento.
  expect(consultaDeMidia).not.toMatch(/and\s+id\s*=\s*\$/);
  // E o turno é ADIADO — a foto ainda está virando texto.
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'pending'"))).toBe(true);
});

/**
 * A idade da mídia é contada de quando ela CHEGOU A NÓS (`created_at`), não do
 * relógio do aparelho (`sent_at` = timestamp do WhatsApp no inbound). Foto
 * entregue com atraso — aparelho offline, canal reconectando — tem `sent_at`
 * antigo e nasceria "além do teto": o turno seguiria sem esperar a leitura.
 *
 * E mídia sem `media_url` nunca entra na esteira (sem ela o
 * `media.persist_requested` não é emitido): esperar por ela só atrasa o texto.
 */
it('espera da mídia: âncora é created_at (não sent_at) e só conta mídia com media_url', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  process.env.__ESPERA__ = '1000';
  await drainTick(
    poolFalso({ type: 'image', media_derived_status: null }, calls, undefined, undefined, params),
    knobs, log,
  );
  const iEspera = calls.findIndex((s) => /as\s+quando/.test(s));
  const consultaDeMidia = calls[iEspera] ?? '';
  // A âncora é o PEDIDO da leitura quando ela foi reaberta (foto adiada por
  // falta de leitor), senão a chegada. Sem isto, uma foto antiga reaberta agora
  // já nasceria além do teto e o turno não esperaria a descrição que acabou de
  // pedir. E a ordem segue a âncora: uma reaberta antiga fora das 20 primeiras
  // por `created_at` nunca seria esperada.
  //
  // A âncora mora em `metadata`, e o cast dela só roda DEPOIS de o texto casar o
  // ISO-8601 de calendário real: lixo ali derrubava a consulta inteira e calava a
  // IA da empresa. Data futura cai na chegada — `least(…, now())` seria "pedida
  // agora" a cada rodada, e o turno esperaria para sempre.
  expect(consultaDeMidia).toMatch(
    /case\s+when\s+coalesce\(metadata->>'derivacao_pedida_em',\s*''\)\s+!~\s+\$4\s+then\s+created_at/,
  );
  expect(consultaDeMidia).toMatch(
    /when\s+\(metadata->>'derivacao_pedida_em'\)::timestamptz\s+>\s+now\(\)\s+then\s+created_at/,
  );
  expect(consultaDeMidia).toMatch(/end\s+as\s+quando/);
  expect(params[iEspera]?.[3]).toBe(ANCORA_ISO_8601);
  expect(consultaDeMidia).toMatch(/order by quando desc/);
  expect(consultaDeMidia).not.toMatch(/sent_at/);
  expect(consultaDeMidia).toMatch(/media_url\s+is\s+not\s+null/);
});

/**
 * O padrão da âncora aceita o que `jsonb_build_object('…', now())` grava e
 * recusa tudo o que o Postgres não converteria — o mesmo texto roda no banco
 * (`tests/invariants/leitura-adiada.test.ts` prova o cast lá). Data que não
 * existe no calendário casaria um padrão só de forma e derrubaria o cast.
 */
it.each([
  ['2026-10-31T18:01:00.123456+00:00', true],
  ['2026-10-31T18:01:00+00:00', true],
  ['2026-10-31T15:01:00.5-03:00', true],
  ['2026-10-31T23:31:00.1+05:30', true],
  ['2026-10-31T18:01:00Z', true],
  ['2028-02-29T10:00:00+00:00', true],
  ['2000-02-29T10:00:00+00:00', true],
  ['2026-02-29T10:00:00+00:00', false],
  ['2026-02-30T10:00:00+00:00', false],
  ['2026-04-31T10:00:00+00:00', false],
  ['2026-13-01T10:00:00+00:00', false],
  ['2026-10-31T24:00:00+00:00', false],
  ['2026-10-31T18:01:00', false],
  ['2026-10-31', false],
  ['infinity', false],
  ['now', false],
  ['lixo', false],
  ['', false],
  ["2026-10-31T18:01:00+00:00'; drop table messages; --", false],
])('âncora %j casa o padrão? %s', (texto, casa) => {
  expect(new RegExp(ANCORA_ISO_8601).test(texto)).toBe(casa);
});

/**
 * FOTO ADIADA POR FALTA DE LEITOR (MEDIA_VISION_WITHOUT_READER=defer): o turno
 * que VAI ler a conversa pede a descrição e espera por ela. O ponto certo é
 * depois do portão de quem atende e da elegibilidade — é ali que se sabe que um
 * agente vai ler — e antes da espera, que segura o primeiro turno.
 */
it('foto adiada: o turno que vai ler pede a leitura da conversa e ADIA', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      // A espera vê a foto reaberta, com status nulo e a âncora no pedido.
      { type: 'image', media_derived_status: null, quando: new Date().toISOString() },
      calls,
      { tem_agente: true, tem_roteador: false },
      { rows: [{ emit_event: 'ev-novo' }] },
      params,
    ),
    knobs,
    log,
  );
  const iPortao = calls.findIndex((s) => s.includes('tem_agente'));
  const iReabre = calls.findIndex((s) => s.includes('derivacao_adiada'));
  expect(iReabre, 'a reabertura não rodou').toBeGreaterThan(-1);
  expect(iReabre, 'a reabertura tem de vir DEPOIS do portão de quem atende').toBeGreaterThan(iPortao);
  // Sem dono resolvido, o lote de sempre e sem limite de idade (o dreno lê agora).
  expect(params[iReabre]).toEqual([event.organization_id, event.payload.conversation_id, LOTE_DE_REABERTURA, null]);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'pending'") && s.includes('next_attempt_at'))).toBe(true);
});

/**
 * O AGENTE QUE DESLIGOU "VER AS FOTOS" (9108) recebe o aviso de imagem não vista
 * no lugar da descrição. Mas quem responde o turno é escolhido DEPOIS do dreno
 * (`resolveTurnAgent`: roteador, campanha) e pode ser outro agente, que vê. Então
 * o "não" do agente da conversa não basta: a régua é a da empresa
 * (`haLeitorDaDescricao`), e a espera da foto não depende do agente.
 */
const versaoDoDono = (extra: Record<string, unknown>) => ({
  agent_id: 'ag1', version_id: 'v1', agent_name: 'Recepção', system_prompt: 'x', provider: 'anthropic',
  model: 'claude-sonnet-4-6', max_steps: 10, history_message_window: 20, history_token_window: 8000,
  inbound_debounce_ms: null, multimodal_input: true, image_vision_enabled: true, ...extra,
});

it('agente que não vê imagens, numa empresa sem quem veja: não reabre, e a foto adiada não segura o turno', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      { type: 'image', media_derived_status: 'skipped', quando: new Date().toISOString() },
      calls,
      { tem_agente: true, tem_roteador: false },
      { rows: [{ emit_event: 'ev-novo' }] },
      [],
      versaoDoDono({ image_vision_enabled: false }),
      false,
    ),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes('as tem_leitor')), 'o não do agente tem de consultar a empresa').toBe(true);
  expect(calls.some((s) => s.includes('derivacao_adiada')), 'pediu visão sem ninguém que a leia').toBe(false);
  expect(calls.some((s) => s.includes('job_queue')), 'o turno ficou segurado pela foto adiada').toBe(true);
});

it('agente da conversa sem visão, mas a empresa tem quem veja (o roteador pode entregar a outro): reabre o lote de sempre e espera', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      { type: 'image', media_derived_status: null, quando: new Date().toISOString() },
      calls,
      { tem_agente: true, tem_roteador: true },
      { rows: [{ emit_event: 'ev-novo' }] },
      params,
      versaoDoDono({ image_vision_enabled: false, history_message_window: 37 }),
      true,
    ),
    knobs,
    log,
  );
  const iReabre = calls.findIndex((s) => s.includes('derivacao_adiada'));
  expect(iReabre, 'o agente que vê, escolhido depois, ficaria sem a descrição').toBeGreaterThan(-1);
  expect(params[iReabre]).toEqual([event.organization_id, event.payload.conversation_id, LOTE_DE_REABERTURA, null]);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
});

it('foto JÁ sendo descrita segura o turno mesmo com o agente da conversa sem visão (o comprovante + "já paguei")', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      { type: 'image', media_derived_status: 'pending', quando: new Date().toISOString() },
      calls,
      { tem_agente: true, tem_roteador: true },
      { rows: [] },
      params,
      versaoDoDono({ image_vision_enabled: false }),
    ),
    knobs,
    log,
  );
  const iEspera = calls.findIndex((s) => /as\s+quando/.test(s));
  expect(iEspera).toBeGreaterThan(-1);
  expect(params[iEspera]?.[2], 'a espera tirou a foto da lista').toEqual([...TIPOS_DERIVAVEIS]);
  expect(calls.some((s) => s.includes('job_queue')), 'o turno saiu sem a descrição que estava chegando').toBe(false);
});

it('sem agente resolvido (número só com roteador) e sem quem veja na empresa: não reabre', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      { type: 'image', media_derived_status: 'skipped', quando: new Date().toISOString() },
      calls,
      { tem_agente: false, tem_roteador: true },
      { rows: [{ emit_event: 'ev-novo' }] },
      [],
      undefined,
      false,
    ),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes('as tem_leitor'))).toBe(true);
  expect(calls.some((s) => s.includes('derivacao_adiada')), 'pagou visão sem ninguém que a leia').toBe(false);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it('controle: o mesmo agente com a opção ligada reabre até a janela de histórico DELE e espera', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(
      { type: 'image', media_derived_status: null, quando: new Date().toISOString() },
      calls,
      { tem_agente: true, tem_roteador: false },
      { rows: [{ emit_event: 'ev-novo' }] },
      params,
      versaoDoDono({ image_vision_enabled: true, history_message_window: 37 }),
    ),
    knobs,
    log,
  );
  const iReabre = calls.findIndex((s) => s.includes('derivacao_adiada'));
  expect(iReabre).toBeGreaterThan(-1);
  expect(params[iReabre]).toEqual([event.organization_id, event.payload.conversation_id, 37, null]);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
});

it('agente que não vê imagens ainda espera o ÁUDIO', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '1000';
  await drainTick(
    poolFalso({ type: 'audio', media_derived_status: null }, calls, undefined, undefined, [],
      versaoDoDono({ image_vision_enabled: false })),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'pending'") && s.includes('next_attempt_at'))).toBe(true);
});

it('controle: sem quem atenda, nada é reaberto (a reabertura vem depois do portão)', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: false, tem_roteador: false }),
    knobs, log,
  );
  expect(calls.some((s) => s.includes('derivacao_adiada'))).toBe(false);
});

it('controle: a reabertura falhou — o turno segue o fluxo normal', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: true, tem_roteador: false }, new Error('deadlock detected')),
    knobs, log,
  );
  expect(calls.some((s) => s.includes('derivacao_adiada'))).toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

/**
 * Mídia que o worker PULA de propósito (vídeo com leitura desligada — o padrão)
 * é gravada como `skipped` e não segura o turno. Antes ficava null para sempre,
 * e "vídeo + texto" atrasava a resposta do texto até o teto de 120s.
 */
it('mídia skipped (vídeo com leitura desligada): turno segue sem esperar', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '1000';
  await drainTick(poolFalso({ type: 'video', media_derived_status: 'skipped' }, calls), knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

/**
 * Catraca do teto (issue #543): 90s é o valor que o #530 teve de abandonar.
 *
 * O PR #530 subiu o teto de 45s para 120s, mas os dois casos que exercitam o
 * teto usavam 1s (adia) e 150s (segue) — NENHUM caía entre 45s e 120s, a única
 * janela onde o comportamento mudou. Medido na triagem do #530: reverter o teto
 * para 45_000 mantendo todo o resto dava 0 vermelhos, a suíte inteira verde.
 *
 * 90s cai dentro da janela: com o teto em 120s o turno é adiado; revertido para
 * 45s, ele segue — e este caso fica vermelho. Junto com o caso de 150s, o teto
 * fica preso em (90s, 150s]: abaixo dele o cliente volta a receber "não consegui
 * ouvir seu áudio" com a transcrição chegando segundos depois (o defeito do
 * Alfran), acima dele o cliente espera minutos.
 */
it('áudio esperando 90s (janela 45s–120s do #530): turno segue ADIADO, não despachado sem o texto', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '90000'; // 90s — dentro do teto de 120s e fora do antigo de 45s
  await drainTick(poolFalso({ type: 'audio', media_derived_status: null }, calls), knobs, log);
  expect(calls.some((s) => /as\s+quando/.test(s))).toBe(true);
  // Nada de job: a resposta não sai antes de o texto derivado existir.
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  // Adiar não é falha: volta a 'pending' com espera curta, sem gastar tentativa.
  expect(calls.some((s) => s.includes("status = 'pending'") && s.includes('next_attempt_at'))).toBe(true);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(false);
});

it('mensagem de texto não espera nada', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(poolFalso({ type: 'text', media_derived_status: null }, calls), knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

/**
 * Coalescência não pode considerar job em HOLD (`held_run_after` no payload).
 *
 * `run_after > now()` sozinho casa com um job em hold — `enforceHolds`
 * (session-watchdog.ts) usa `run_after = 'infinity'` como marcador, e
 * 'infinity' É maior que `now()`. Um hold por sessão MORTA (WhatsApp
 * reconectado, sessão antiga arquivada) nunca libera — a condição de release
 * exige a MESMA sessão antiga voltar a 'WORKING'. Sem esta exclusão, toda
 * mensagem nova do mesmo contato — inclusive numa sessão NOVA — coalescia
 * nesse job morto para sempre: o evento saía "done", sem erro, e nenhum
 * turno rodava. Medido em produção (2026-09-14): 6 mensagens em 7h, zero
 * resposta.
 */
it('coalescência exclui job em hold (held_run_after) — sessão morta não sequestra mensagem nova', async () => {
  process.env.__ESPERA__ = '0';
  const debounceKnobs = { ...knobs, debounceMs: 500 };
  const calls: string[] = [];
  const query = vi.fn().mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('returning e.id')) return { rows: [eventoDeAudio(0)] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes('media_derived_status')) return { rows: [{ type: 'text', media_derived_status: null }] };
    // A coalescência real (com o predicado corrigido) não encontra nada — o
    // único job pendente do contato está em hold e a query já o exclui.
    if (sql.includes('select id from job_queue')) return { rows: [] };
    if (sql.includes('insert into job_queue')) return { rows: [{ id: 'job-novo' }] };
    return { rows: [] };
  });
  await drainTick({ query } as unknown as pg.Pool, debounceKnobs, log);

  const coalescencia = calls.find((s) =>
    s.includes('select id, payload, created_at, run_after from job_queue'),
  );
  expect(coalescencia, 'a query de coalescência deveria ter rodado').toBeTruthy();
  expect(coalescencia).toContain('held_run_after');
  // Sem o job em hold como falso-positivo, o turno segue e enfileira um job novo.
  expect(calls.some((s) => s.includes('insert into job_queue'))).toBe(true);
});

/**
 * #196 (b): a carona EMPURRA a janela do job da rajada.
 *
 * O drain não decide sozinho — ele entrega o `debounceMaxMs` (o
 * `INBOUND_BURST_MAX_MS` da instalação) e o módulo de debounce faz o UPDATE. O
 * que este caso prende é o FIO: sem o knob chegando aqui, a janela volta a ser
 * ancorada e o defeito do #196 volta em silêncio.
 */
it('carona na rajada estende o run_after do job — e o teto do knob chega na consulta', async () => {
  const calls: string[] = [];
  const params: unknown[][] = [];
  const agora = Date.now();
  const created = new Date(agora - 12_000);
  const runAfter = new Date(agora - 4_000); // janela ancorada JÁ vencida
  const query = vi.fn().mockImplementation((sql: string, p: unknown[] = []) => {
    calls.push(sql);
    params.push(p);
    if (sql.includes('as tem_leitor')) return { rows: [{ settings: {}, tem_leitor: true }] };
    if (sql.includes('returning e.id')) return { rows: [eventoDeAudio(12_000)] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes('media_derived_status')) return { rows: [{ type: 'text', media_derived_status: null }] };
    // O job da rajada segue PENDENTE e dentro do teto: é o caso do #196.
    if (sql.includes('select id, payload, created_at, run_after from job_queue')) {
      return { rows: [{ id: 'job-rajada', payload: {}, created_at: created, run_after: runAfter }] };
    }
    if (sql.includes('update job_queue set run_after')) return { rows: [], rowCount: 1 };
    return { rows: [] };
  });

  await drainTick(
    { query } as unknown as pg.Pool,
    { ...knobs, debounceMs: 8_000, debounceMaxMs: 45_000 },
    log,
  );

  const consulta = calls.findIndex((s) =>
    s.includes('select id, payload, created_at, run_after from job_queue'),
  );
  expect(consulta, 'a consulta de carona deveria ter rodado').toBeGreaterThanOrEqual(0);
  expect(params[consulta], 'a carona é do contato NESTA conversa (#5926)').toEqual([
    event.organization_id,
    event.payload.contact_id,
    45_000,
    event.payload.conversation_id,
  ]);

  const estender = calls.findIndex((s) => s.includes('update job_queue set run_after'));
  expect(estender, 'a carona tinha de empurrar a janela — sem isso o #196 volta').toBeGreaterThan(
    consulta,
  );
  const [jobId, novoRunAfter, org] = params[estender]!;
  expect(jobId).toBe('job-rajada');
  expect(org).toBe(event.organization_id);
  // `run_after = agora + debounce` (8s), porque o teto (45s desde o created_at)
  // está longe: quem manda é a janela curta.
  expect(Date.parse(String(novoRunAfter))).toBeGreaterThan(runAfter.getTime());
  expect(Date.parse(String(novoRunAfter)) - agora).toBeLessThanOrEqual(8_000 + 1_000);
  expect(calls.some((s) => s.includes('insert into job_queue'))).toBe(false);
});


/**
 * Agente pausado não pode custar dinheiro.
 *
 * Medido em VPS com o agente despublicado pela tela: UMA mensagem rodou o
 * pipeline inteiro — 6 chamadas ao LLM, ~2 centavos — e ainda produziu
 * resposta. "Pausei o agente" tem que significar "parou de gastar".
 */
const textoSimples = { type: 'text', media_derived_status: null };

it('sem agente publicado e sem roteador: turno pulado ANTES de qualquer gasto', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: false, tem_roteador: false }),
    knobs, log,
  );
  expect(calls.some((s) => s.includes('tem_agente'))).toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it('com agente publicado: turno segue', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: true, tem_roteador: false }),
    knobs, log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it('sem agente MAS com roteador que resolve alguém: turno segue (caminho genérico preservado)', async () => {
  const calls: string[] = [];
  process.env.__ESPERA__ = '0';
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: false, tem_roteador: true }),
    knobs, log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

/**
 * Anti-backlog + gate de elegibilidade (migration 0203).
 *
 * `poolElegibilidade` estende o pool falso com as duas consultas novas: a de
 * supersessão (última inbound da conversa) e a de elegibilidade (gate do canal
 * + travas do contato).
 */
function poolElegibilidade(
  calls: string[],
  opts: {
    ultimaInboundId?: string;
    aiGate?: string | null;
    aiGateMode?: string | null;
    aiTestPhoneNumbers?: string[];
    phoneNumber?: string | null;
    aiAuthorizedAt?: string | null;
    forceHuman?: boolean;
    assigneeKind?: string | null;
    botSilencedUntil?: string | null;
    orgStatus?: string | null;
    provider?: string;
    tetoDoAnonimo?: number;
    respostasDaIa?: number;
  } = {},
) {
  const inboundId = '44444444-4444-4444-8444-444444444444';
  const query = vi.fn().mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('returning e.id')) return { rows: [{ ...event, created_at: new Date().toISOString() }] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes("sent_via = 'ai'")) return { rows: [{ total: opts.respostasDaIa ?? 0 }] };
    if (sql.includes("direction = 'inbound'")) {
      return { rows: [{ id: opts.ultimaInboundId ?? inboundId }] };
    }
    if (sql.includes('channel_metadata')) {
      return {
        rows: [
          {
            channel_metadata: {
              ai_gate: opts.aiGate ?? null,
              ai_gate_mode: opts.aiGateMode ?? null,
              ai_test_phone_numbers: opts.aiTestPhoneNumbers ?? [],
              ...(opts.tetoDoAnonimo !== undefined
                ? { webchat: { teto_anonimo: opts.tetoDoAnonimo } }
                : {}),
            },
            provider: opts.provider ?? null,
            force_human: opts.forceHuman ?? false,
            assignee_kind: opts.assigneeKind ?? 'ai',
            bot_silenced_until: opts.botSilencedUntil ?? null,
            ai_authorized_at: opts.aiAuthorizedAt ?? null,
            phone_number: opts.phoneNumber ?? null,
            org_status: opts.orgStatus === undefined ? 'active' : opts.orgStatus,
          },
        ],
      };
    }
    if (sql.includes('media_derived_status')) return { rows: [{ type: 'text', media_derived_status: null }] };
    return { rows: [] };
  });
  return { query } as unknown as pg.Pool;
}

/**
 * #5593 (triagem do #5639): sem agente assistido no canal, a mensagem que chega
 * durante a pausa é descartada AQUI, antes de existir `inbound_turn`. O marcador
 * da pendência tem que nascer neste pulo, no mesmo formato do turno
 * (`crm_event_id` = id do evento), senão a devolução não a responde.
 */
function gravacoesDoMarcador(pool: pg.Pool): unknown[][] {
  const query = (pool as unknown as { query: { mock: { calls: unknown[][] } } }).query;
  return query.mock.calls.filter(
    ([sql]) => typeof sql === 'string' && sql.includes('update conversations') && sql.includes('jsonb_build_object'),
  );
}

const MOTIVOS_DA_PAUSA = [
  ['force_human', { forceHuman: true }],
  ['conversa_silenciada', { botSilencedUntil: 'infinity' }],
  ['conversa_de_humano', { assigneeKind: 'user' }],
] as const;

for (const [motivo, opts] of MOTIVOS_DA_PAUSA) {
  it(`pausa (${motivo}) no drain: sem job, e a mensagem fica marcada como pendente`, async () => {
    const calls: string[] = [];
    const pool = poolElegibilidade(calls, opts);
    await drainTick(pool, knobs, log);
    expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
    const gravacoes = gravacoesDoMarcador(pool);
    expect(gravacoes).toHaveLength(1);
    expect(gravacoes[0]![1]).toEqual([
      event.organization_id,
      event.payload.conversation_id,
      CHAVE_PENDENCIA_NA_PAUSA,
      event.payload.inbound_message_id,
      event.id,
    ]);
    // O marcador gravado ANTES do evento virar done: falha nele re-tenta o evento.
    const iMarcador = calls.findIndex((s) => s.includes('update conversations'));
    const iDone = calls.findIndex((s) => s.includes("status = 'done'"));
    expect(iMarcador).toBeGreaterThan(-1);
    expect(iMarcador).toBeLessThan(iDone);
  });
}

it('bloqueio que não é pausa (allowlist) e conversa elegível: nenhum marcador', async () => {
  const bloqueado = poolElegibilidade([], { aiGate: 'allowlist', aiAuthorizedAt: null });
  await drainTick(bloqueado, knobs, log);
  expect(gravacoesDoMarcador(bloqueado)).toHaveLength(0);

  const calls: string[] = [];
  const livre = poolElegibilidade(calls);
  await drainTick(livre, knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
  expect(gravacoesDoMarcador(livre)).toHaveLength(0);
});

it('falha ao gravar o marcador da pausa: o evento NÃO vira done (re-tenta)', async () => {
  const calls: string[] = [];
  const pool = poolElegibilidade(calls, { forceHuman: true });
  type Consulta = (sql: string, params?: unknown[]) => unknown;
  const query = (pool as unknown as { query: import('vitest').Mock<Consulta> }).query;
  const original = query.getMockImplementation() as Consulta;
  query.mockImplementation((sql: string, params?: unknown[]) => {
    if (sql.includes('update conversations') && sql.includes('jsonb_build_object')) {
      calls.push(sql);
      throw new Error('banco caiu');
    }
    return original(sql, params);
  });
  await drainTick(pool, knobs, log);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(false);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes('last_error'))).toBe(true);
});

it('evento superado por inbound mais recente: turno pulado, sem job, sem gasto', async () => {
  const calls: string[] = [];
  await drainTick(poolElegibilidade(calls, { ultimaInboundId: 'outra-mensagem-mais-nova' }), knobs, log);
  expect(calls.some((s) => s.includes("direction = 'inbound'"))).toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it('gate: organização não operante na leitura de elegibilidade → turno pulado, sem job', async () => {
  const calls: string[] = [];
  await drainTick(poolElegibilidade(calls, { orgStatus: 'suspended' }), knobs, log);
  const consulta = calls.find((s) => s.includes('channel_metadata'));
  expect(consulta, 'a consulta de elegibilidade não rodou').toBeDefined();
  expect(consulta).toMatch(/join organizations o on o\.id = cv\.organization_id/);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
});

it("gate 'allowlist' + contato NÃO autorizado: turno pulado, sem job, sem gasto", async () => {
  const calls: string[] = [];
  await drainTick(poolElegibilidade(calls, { aiGate: 'allowlist', aiAuthorizedAt: null }), knobs, log);
  expect(calls.some((s) => s.includes('channel_metadata'))).toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it("pré-go-live: número de teste segue e contato autorizado fora da lista para", async () => {
  const callsPermitido: string[] = [];
  await drainTick(
    poolElegibilidade(callsPermitido, {
      aiGate: 'allowlist',
      aiGateMode: 'pre_go_live',
      aiTestPhoneNumbers: ['+5585987654321'],
      phoneNumber: '+5585987654321',
    }),
    knobs,
    log,
  );
  expect(callsPermitido.some((s) => s.includes('job_queue'))).toBe(true);

  const callsBloqueado: string[] = [];
  await drainTick(
    poolElegibilidade(callsBloqueado, {
      aiGate: 'allowlist',
      aiGateMode: 'pre_go_live',
      aiTestPhoneNumbers: ['+5585987654321'],
      phoneNumber: '+5585987654000',
      aiAuthorizedAt: new Date().toISOString(),
    }),
    knobs,
    log,
  );
  expect(callsBloqueado.some((s) => s.includes('job_queue'))).toBe(false);
});

it("gate 'allowlist' + contato autorizado agora: turno segue", async () => {
  const calls: string[] = [];
  await drainTick(
    poolElegibilidade(calls, { aiGate: 'allowlist', aiAuthorizedAt: new Date().toISOString() }),
    { ...knobs, allowlistTtlMs: 21 * 24 * 60 * 60 * 1000 },
    log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it("gate 'allowlist' + autorização EXPIRADA (fora do TTL): turno pulado", async () => {
  const calls: string[] = [];
  const antiga = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
  await drainTick(
    poolElegibilidade(calls, { aiGate: 'allowlist', aiAuthorizedAt: antiga }),
    { ...knobs, allowlistTtlMs: 21 * 24 * 60 * 60 * 1000 },
    log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it("gate 'open' (default): contato sem autorização NÃO é barrado — comportamento de hoje", async () => {
  const calls: string[] = [];
  await drainTick(poolElegibilidade(calls, { aiGate: null, aiAuthorizedAt: null }), knobs, log);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it("gate 'allowlist' + force_human: turno pulado mesmo com autorização", async () => {
  const calls: string[] = [];
  await drainTick(
    poolElegibilidade(calls, {
      aiGate: 'allowlist',
      aiAuthorizedAt: new Date().toISOString(),
      forceHuman: true,
    }),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
});

/**
 * R7 — a consulta da "última inbound" (anti-backlog) desempata por recência
 * REAL, nunca por `id` (uuid aleatório). `order by sent_at desc nulls last, id
 * desc` elegia a mensagem ANTIGA por sorteio quando dois inbound tinham o mesmo
 * `sent_at`. A cerca guarda a cláusula seguindo o padrão do repo (migration
 * 0027): `coalesce(sent_at, created_at)`.
 */
it("anti-backlog: ordena a última inbound por coalesce(sent_at, created_at), não por id sozinho", async () => {
  const calls: string[] = [];
  await drainTick(poolElegibilidade(calls), knobs, log);
  const consultaUltima = calls.find((s) => s.includes("direction = 'inbound'"));
  expect(consultaUltima).toBeDefined();
  expect(consultaUltima).toContain('coalesce(sent_at, created_at) desc');
  expect(consultaUltima).not.toContain('nulls last');
});

/**
 * #2797 — a REAÇÃO não supera o texto que ela segue.
 *
 * O cliente escreve e, segundos depois, reage (👍) a uma mensagem anterior. A
 * reação é linha `inbound` em `messages` (`type = 'reaction'`, gravada por
 * `lib/channels/reacao.ts`), mas não emite `ai_agent.dispatch_requested`: não
 * tem turno próprio. Contada como "inbound mais recente", ela fazia o evento do
 * texto sair como superado, sem job — e ninguém respondia (medido na 1.109.0,
 * com a API oficial: o evento saiu `done`, sem linha em `job_queue`).
 *
 * O pool falso responde à consulta da última inbound a partir das linhas da
 * conversa e só tira a reação quando a CONSULTA a exclui: é isso que estes
 * casos distinguem. A ordem da consulta tem cerca própria
 * (`tests/invariants/drain-recencia-inbound.test.ts`).
 */
const TEXTO_DO_EVENTO = '44444444-4444-4444-8444-444444444444';

type LinhaDaConversa = { id: string; type: string; sent_at: string };

function ultimaInboundDaConversa(sql: string, linhas: LinhaDaConversa[]): Array<{ id: string }> {
  const excluiReacao = /\btype\s*(?:<>|!=)\s*'reaction'/.test(sql);
  return linhas
    .filter((l) => !(excluiReacao && l.type === 'reaction'))
    .sort((a, b) => b.sent_at.localeCompare(a.sent_at))
    .slice(0, 1)
    .map((l) => ({ id: l.id }));
}

function poolDaConversa(calls: string[], jobs: unknown[][], linhas: LinhaDaConversa[]) {
  const base = poolElegibilidade(calls);
  const query = vi.fn().mockImplementation((sql: string, params?: unknown[]) => {
    if (sql.includes('select id from messages') && sql.includes("direction = 'inbound'")) {
      calls.push(sql);
      return { rows: ultimaInboundDaConversa(sql, linhas) };
    }
    if (sql.includes('insert into job_queue')) {
      calls.push(sql);
      jobs.push(params ?? []);
      return { rows: [{ id: 'job-do-texto' }] };
    }
    return base.query(sql, params);
  });
  return { query } as unknown as pg.Pool;
}

it('#2797: texto seguido de reação — o texto ainda ganha o inbound_turn', async () => {
  const calls: string[] = [];
  const jobs: unknown[][] = [];
  await drainTick(
    poolDaConversa(calls, jobs, [
      { id: TEXTO_DO_EVENTO, type: 'text', sent_at: '2026-11-13T23:01:21.000Z' },
      // gravada ANTES de o dreno consumir o evento do texto, como no caso medido
      { id: 'reacao-depois-do-texto', type: 'reaction', sent_at: '2026-11-13T23:01:29.000Z' },
    ]),
    knobs,
    log,
  );
  expect(jobs, 'a reação calou o texto: o evento saiu como superado, sem job').toHaveLength(1);
  expect(jobs[0]?.[2]).toBe('inbound_turn');
  expect((jobs[0]?.[4] as { inbound_message_id?: string }).inbound_message_id).toBe(TEXTO_DO_EVENTO);
});

it('#2797, controle: um TEXTO mais novo depois da reação continua superando o evento', async () => {
  const calls: string[] = [];
  const jobs: unknown[][] = [];
  await drainTick(
    poolDaConversa(calls, jobs, [
      { id: TEXTO_DO_EVENTO, type: 'text', sent_at: '2026-11-13T23:01:21.000Z' },
      { id: 'reacao-depois-do-texto', type: 'reaction', sent_at: '2026-11-13T23:01:29.000Z' },
      { id: 'texto-mais-novo', type: 'text', sent_at: '2026-11-13T23:01:40.000Z' },
    ]),
    knobs,
    log,
  );
  expect(jobs, 'o filtro da reação desligou o anti-backlog').toHaveLength(0);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

/**
 * #6519 — reação do cliente à última mensagem do agente abre um turno.
 *
 * A opção é do agente (`trigger_config.reacao_abre_turno`, desligada por
 * padrão). No dreno: evento de reação com a opção ligada enfileira `inbound_turn`
 * com o id da reação; sem a opção, o evento é consumido sem job. Reação
 * superada por outra inbound mais nova também não ganha job.
 */
const EVENTO_REACAO_ID = '55555555-5555-4555-8555-555555555555';

function eventoDeReacao() {
  return {
    ...event,
    payload: { ...event.payload, inbound_message_id: EVENTO_REACAO_ID, reacao: true },
    created_at: new Date().toISOString(),
  };
}

function poolDaReacao(
  ligada: boolean,
  calls: string[],
  jobs: unknown[][],
  ultimaInbound?: { id: string },
) {
  const base = poolFalso(
    { type: 'text', media_derived_status: null },
    calls,
    { tem_agente: true, tem_roteador: false },
    { rows: [] },
    [],
    versaoDoDono({ trigger_config: { reacao_abre_turno: ligada } }),
    true,
  );
  return {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('returning e.id')) return { rows: [eventoDeReacao()] };
      if (sql.includes('select id from messages') && sql.includes("direction = 'inbound'")) {
        calls.push(sql);
        return { rows: ultimaInbound ? [ultimaInbound] : [] };
      }
      if (sql.includes('insert into job_queue')) {
        calls.push(sql);
        jobs.push(params);
        return { rows: [{ id: 'job-da-reacao' }] };
      }
      return (base as unknown as pg.Pool).query(sql as never, params as never);
    }),
  } as unknown as pg.Pool;
}

it('#6519: reação com a opção ligada enfileira o inbound_turn do id da reação', async () => {
  const calls: string[] = [];
  const jobs: unknown[][] = [];
  await drainTick(poolDaReacao(true, calls, jobs), knobs, log);

  expect(jobs, 'a reação com a opção ligada não enfileirou turno').toHaveLength(1);
  expect(jobs[0]?.[2]).toBe('inbound_turn');
  expect((jobs[0]?.[4] as { inbound_message_id?: string }).inbound_message_id).toBe(EVENTO_REACAO_ID);
});

it('#6519, controle: reação com a opção desligada é consumida sem job (comportamento de hoje)', async () => {
  const calls: string[] = [];
  const jobs: unknown[][] = [];
  await drainTick(poolDaReacao(false, calls, jobs), knobs, log);

  expect(jobs, 'a reação abriu turno com a opção desligada').toHaveLength(0);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

it('#6519: reação superada por outra inbound mais nova não abre turno', async () => {
  const calls: string[] = [];
  const jobs: unknown[][] = [];
  await drainTick(
    poolDaReacao(true, calls, jobs, { id: 'texto-mais-novo-depois-da-reacao' }),
    knobs,
    log,
  );

  expect(jobs, 'a reação abriu turno depois de uma inbound mais nova').toHaveLength(0);
  expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
});

/**
 * #6519 — a reação pulada pela pausa NÃO vira pendência. O marcador da pausa
 * existe para a devolução responder a mensagem que ficou sem resposta; gravado
 * com o id de uma reação, a devolução abriria um turno com um 👍 que a equipe
 * já viu, depois de a pessoa ter atendido.
 */
for (const [motivo, opts] of MOTIVOS_DA_PAUSA) {
  it(`#6519: reação durante a pausa (${motivo}) não deixa turno pendente`, async () => {
    const calls: string[] = [];
    const base = poolElegibilidade(calls, { ...opts, ultimaInboundId: EVENTO_REACAO_ID });
    const consultar = (base as unknown as { query: (sql: string, params?: unknown[]) => unknown }).query;
    const pool = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('returning e.id')) {
          calls.push(sql);
          return { rows: [eventoDeReacao()] };
        }
        if (sql.includes('select active_ai_agent_id')) {
          return { rows: [{ active_ai_agent_id: 'ag1', contact_id: null }] };
        }
        if (sql.includes('a.published_version_id') && sql.includes('a.id = $2')) {
          return { rows: [versaoDoDono({ trigger_config: { reacao_abre_turno: true } })] };
        }
        return consultar(sql, params);
      }),
    } as unknown as pg.Pool;

    await drainTick(pool, knobs, log);

    // Controle: a reação passou do anti-backlog e da opção do agente e chegou ao
    // portão — sem isto o teste ficaria verde por ter parado antes.
    expect(
      calls.some((s) => s.includes('channel_metadata')),
      'a reação nem chegou ao portão de elegibilidade',
    ).toBe(true);
    expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
    expect(
      gravacoesDoMarcador(pool),
      'a reação da pausa virou pendência — a devolução abriria turno com ela',
    ).toHaveLength(0);
    expect(calls.some((s) => s.includes("status = 'done'"))).toBe(true);
  });
}

/**
 * #2729 — a segunda camada da regra nº 12: o skip do grupo continua sendo a
 * primeira coisa depois do run-lock, e ele só abre para a chave POR GRUPO
 * `ia_responde = true`. `false`, `null` (linha gravada por uma versão anterior,
 * coluna ainda nula) ou coluna que nem veio no SELECT continuam pulando — falha
 * fechada. A primeira camada é o evento à parte `message.group_received`, que
 * este arquivo não toca.
 */
it('#2729: grupo só passa pela guarda do engine quando a chave por grupo libera a IA', async () => {
  const chamadas = async (grupo: { is_group: boolean; ia_responde: boolean | null }) => {
    const calls: string[] = [];
    const query = (sql: string) => {
      calls.push(sql);
      if (sql.includes('returning e.id')) return { rows: [event] };
      if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
      if (sql.includes('is_group')) return { rows: [grupo] };
      if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
      return { rows: [] };
    };
    await drainTick({ query } as unknown as pg.Pool, knobs, log);
    return calls;
  };

  const desligada = await chamadas({ is_group: true, ia_responde: false });
  expect(
    desligada.some((s) => s.includes('tem_agente')),
    'chave desligada: o grupo tem de ser pulado antes da capacidade da sessão',
  ).toBe(false);

  const nula = await chamadas({ is_group: true, ia_responde: null });
  expect(nula.some((s) => s.includes('tem_agente'))).toBe(false);

  const ligada = await chamadas({ is_group: true, ia_responde: true });
  expect(
    ligada.some((s) => s.includes('tem_agente')),
    'chave ligada: a guarda abre e o turno segue o caminho normal',
  ).toBe(true);

  const individual = await chamadas({ is_group: false, ia_responde: null });
  expect(individual.some((s) => s.includes('tem_agente'))).toBe(true);
});

/**
 * #3688 — quem ENFILEIRA é quem acorda o laço da fila.
 *
 * O laço dorme até o teto de 60 s com a fila vazia (recuo exponencial). Sem
 * este aviso, o job que o drain acabou de criar espera o fim da soneca: 49,25 s
 * de atraso no claim, medidos pelo @melgarafael numa chegada 125 s depois de a
 * fila esvaziar. O teste dirige o `drainTick` inteiro e olha o EFEITO na fiação
 * (`knobs.acordarFila`) — reverter a chamada deixa os testes da soneca verdes,
 * porque eles exercitam o laço, não o produtor.
 *
 * O par de baixo é o guarda contra o conserto exagerado: acordar a cada tick,
 * sem job novo, manteria a fila no ritmo curto e devolveria o egress da #3688.
 */
it('#3688: turno enfileirado ACORDA o laço da fila', async () => {
  process.env.__ESPERA__ = '0';
  const calls: string[] = [];
  const acordarFila = vi.fn();
  // O insert DEVOLVE linha: sem ela o `enqueueJob` lança, o `drainTick` engole
  // no catch e o teste veria "nenhum job" onde houve erro de dublê.
  const query = vi.fn().mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('returning e.id')) return { rows: [event] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes('insert into job_queue')) return { rows: [{ id: 'job-novo' }] };
    return { rows: [] };
  });
  await drainTick({ query } as unknown as pg.Pool, { ...knobs, acordarFila }, log);

  expect(calls.some((s) => s.includes('insert into job_queue')), 'nada foi enfileirado').toBe(true);
  expect(acordarFila).toHaveBeenCalledTimes(1);
});

it('#3688: evento consumido SEM job não acorda a fila', async () => {
  process.env.__ESPERA__ = '0';
  const calls: string[] = [];
  const acordarFila = vi.fn();
  // Agente não publicado: o evento vira done e nenhum turno nasce.
  await drainTick(
    poolFalso(textoSimples, calls, { tem_agente: false, tem_roteador: false }),
    { ...knobs, acordarFila },
    log,
  );

  expect(calls.some((s) => s.includes('insert into job_queue'))).toBe(false);
  expect(acordarFila, 'acordar sem job novo devolveria a fila ao ritmo curto').not.toHaveBeenCalled();
});

// ── #3383: a janela mudou e o job adiado não pode continuar dormindo ───────

/** Terça, 22h11 em São Paulo — fora da janela 7h–22h, dentro de 0h–24h. */
const AGORA_DA_JANELA = new Date('2026-07-28T01:11:00Z');
const ABRIDO_PELA_JANELA = {
  adiado_por_janela: { tipo: 'resposta', abertura: '2026-07-29T10:00:00.000Z', janela: '7h-22h' },
};

/**
 * Pool falso que responde o caminho INTEIRO do drain — inclusive a leitura de
 * knobs (`loadChannelKnobs`, reconhecida por `k.resposta_start_hour`) e as
 * duas escritas possíveis na fila: acordar o adiado (`update job_queue`) e
 * enfileirar o turno da mensagem nova (`insert into job_queue`).
 */
function poolDaJanela(
  resposta: [number, number],
  candidato: { id: string; payload: unknown } | null,
): { pool: pg.Pool; chamadas: string[] } {
  const chamadas: string[] = [];
  const query = vi.fn().mockImplementation((sql: string) => {
    chamadas.push(sql);
    if (sql.includes('returning e.id')) return { rows: [eventoDeAudio(0)] };
    if (sql.includes('ai_dispatch_mode')) return { rows: [{ mode: null, status: 'active' }] };
    if (sql.includes('is_group')) return { rows: [{ is_group: false, ia_responde: null }] };
    if (sql.includes('tem_agente')) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (sql.includes('media_derived_status')) return { rows: [] };
    if (sql.includes('k.resposta_start_hour')) {
      return {
        rows: [
          {
            resposta_start_hour: resposta[0],
            resposta_end_hour: resposta[1],
            timezone: 'America/Sao_Paulo',
            org_timezone: null,
          },
        ],
      };
    }
    if (sql.includes('select id, payload, created_at, run_after from job_queue')) {
      return { rows: candidato ? [candidato] : [] };
    }
    if (sql.includes('update job_queue')) return { rows: [{ id: candidato?.id }], rowCount: 1 };
    if (sql.includes('insert into job_queue')) return { rows: [{ id: 'job-novo' }] };
    return { rows: [] };
  });
  return { pool: { query } as unknown as pg.Pool, chamadas };
}

it('#3383 cenário A: janela aberta para 0h–24h — a mensagem nova NÃO entra no job adiado e ele acorda', async () => {
  process.env.__ESPERA__ = '0';
  const { pool, chamadas } = poolDaJanela([0, 24], { id: 'job-adiado', payload: ABRIDO_PELA_JANELA });
  const logLocal = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  await drainTick(pool, { ...knobs, debounceMs: 500, clock: () => AGORA_DA_JANELA }, logLocal as never);

  // O adiado é acordado na MESMA linha — sem insert, sem segundo turno.
  const acordar = chamadas.find((s) => s.includes('update job_queue'));
  expect(acordar, 'o job adiado tinha de ser acordado para não dormir até o horário velho').toBeTruthy();
  expect(acordar).toContain('run_after = now()');
  expect(acordar, 'idempotência: só pendente e só futuro — running nunca re-arma').toContain("status = 'pending'");
  expect(acordar).toContain('run_after > now()');
  expect(acordar).toContain('adiado_por_janela');
  // A mensagem das 22h40 enfileira o PRÓPrio turno, em vez de entrar no adiado.
  expect(chamadas.some((s) => s.includes('insert into job_queue')), 'mensagem nova ganha job próprio').toBe(true);
  expect(
    logLocal.info.mock.calls.some((c) => String(c[0]).includes('não recebe carona')),
    'o drain tem de registrar a recusa da carona',
  ).toBe(true);
});

it('#3383 cenário B: 22h11 com janela 7h–22h fechada — a mensagem continua de carona (regressão zero)', async () => {
  process.env.__ESPERA__ = '0';
  const { pool, chamadas } = poolDaJanela([7, 22], { id: 'job-adiado', payload: ABRIDO_PELA_JANELA });
  const logLocal = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  await drainTick(pool, { ...knobs, debounceMs: 500, clock: () => AGORA_DA_JANELA }, logLocal as never);

  // Ninguém acorda o adiado: ele segue para a abertura de sempre…
  expect(chamadas.some((s) => s.includes('update job_queue')), 'janela fechada = ninguém mexe no job').toBe(false);
  // …e a mensagem viaja de carona nele, sem turno novo (o de hoje, byte a byte).
  expect(chamadas.some((s) => s.includes('insert into job_queue')), 'sem job novo: a mensagem é carona').toBe(false);
  expect(
    logLocal.info.mock.calls.some((c) => String(c[0]).includes('rajada coalescida em job pendente')),
  ).toBe(true);
});

it('#3383: a abertura da janela não desmonta a coalescência normal — só o ADIADO é solto', async () => {
  process.env.__ESPERA__ = '0';
  const { pool, chamadas } = poolDaJanela([0, 24], {
    id: 'job-de-debounce',
    payload: { conversation_id: '11111111-1111-4111-8111-111111111111' },
  });
  const logLocal = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  await drainTick(pool, { ...knobs, debounceMs: 500, clock: () => AGORA_DA_JANELA }, logLocal as never);

  expect(chamadas.some((s) => s.includes('update job_queue')), 'job sem rastro de adiamento não é acordado').toBe(false);
  expect(chamadas.some((s) => s.includes('insert into job_queue')), 'mensagens juntas seguem virando UM job').toBe(false);
  expect(
    logLocal.info.mock.calls.some((c) => String(c[0]).includes('rajada coalescida em job pendente')),
  ).toBe(true);
});

// F4-A: no teto do visitante anônimo quem avisa o visitante e passa a conversa
// para a equipe é o TURNO. Se o drain descartasse o evento, o turno nunca
// nasceria e o visitante ficaria no silêncio.
it('teto do visitante anônimo atingido: o turno é enfileirado para avisar e passar para a equipe', async () => {
  const calls: string[] = [];
  await drainTick(
    poolElegibilidade(calls, { provider: 'webchat', tetoDoAnonimo: 2, respostasDaIa: 2 }),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes("sent_via = 'ai'")), 'a contagem do teto não rodou').toBe(true);
  expect(calls.some((s) => s.includes('job_queue'))).toBe(true);
});

it('teto atingido mas conversa já passada para a equipe (force_human): sem turno', async () => {
  const calls: string[] = [];
  await drainTick(
    poolElegibilidade(calls, { provider: 'webchat', tetoDoAnonimo: 2, respostasDaIa: 2, forceHuman: true }),
    knobs,
    log,
  );
  expect(calls.some((s) => s.includes('job_queue'))).toBe(false);
});
