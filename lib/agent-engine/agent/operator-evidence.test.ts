import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { countPayloadTokens } from '@/lib/ai/estimativa-de-tokens';
import type { LeadCandidate } from '@/lib/leads/active-lead';
import { MARCADOR_NAO_LIDA } from '@/lib/messaging/media/derivable';
import type { Queryable } from '../queue/queue';
import { updateLeadStateInputSchema } from './lead-state';
import {
  loadOperatorEvidence,
  projectOperatorEvidenceMessage,
  renderOperatorEvidence,
  validateOperatorStateEvidence,
  type OperatorEvidence,
  type OperatorEvidenceMessage,
  type OperatorEvidenceStage,
} from './operator-evidence';

type EvidenceRow = Parameters<typeof projectOperatorEvidenceMessage>[0];
type EvidenceOk = Extract<OperatorEvidence, { ok: true }>;

const IDS = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  leadId: '22222222-2222-4222-8222-222222222222',
  conversationId: '33333333-3333-4333-8333-333333333333',
  originJobId: '44444444-4444-4444-8444-444444444444',
};
const PIPELINE = '55555555-5555-4555-8555-555555555555';
const OUTRO_PIPELINE = '66666666-6666-4666-8666-666666666666';
const CHECKPOINT = {
  id: '77777777-7777-4777-8777-777777777777',
  created_at: new Date('2026-11-29T12:05:00.000Z'),
  service_revision: 7,
  demanda_id: '88888888-8888-4888-8888-888888888888',
};
const KNOBS = { historyMessageWindow: 20, historyTokenWindow: 2048, pipelineIds: [PIPELINE] };

function mensagem(overrides: Partial<EvidenceRow> = {}): EvidenceRow {
  return {
    id: 'mensagem-cliente',
    direction: 'inbound',
    type: 'text',
    body: 'Quero o Livro, pode me passar o link?',
    media_derived_text: null,
    media_derived_status: null,
    sent_at: new Date('2026-11-29T12:01:00.000Z'),
    sent_via: null,
    sent_by_user_id: null,
    sent_on_behalf_of_user_id: null,
    metadata: null,
    ...overrides,
  };
}

function card(overrides: Partial<LeadCandidate> = {}): LeadCandidate {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    organization_id: IDS.tenantId,
    pipeline_id: PIPELINE,
    status: 'open',
    last_activity_at: '2026-11-29T12:01:00.000Z',
    created_at: '2026-11-29T11:00:00.000Z',
    ...overrides,
  };
}

function etapa(overrides: Partial<OperatorEvidenceStage> = {}): OperatorEvidenceStage {
  return {
    name: 'Apresentação',
    description: 'Necessidade confirmada antes da apresentação.',
    agent_stage_hint: 'qualified',
    is_won: false,
    is_lost: false,
    ...overrides,
  };
}

function fonte(
  messages: OperatorEvidenceMessage[] = [projectOperatorEvidenceMessage(mensagem())],
  stages: OperatorEvidenceStage[] = [etapa()],
): EvidenceOk {
  return { ok: true, checkpointId: CHECKPOINT.id, messages, stages };
}

function referencia(message: OperatorEvidenceMessage, quote = message.text) {
  return { message_id: message.id, quote };
}

interface LeituraEsperada {
  tabela: 'lead_checkpoints' | 'messages' | 'crm_leads' | 'crm_stages' | 'catalog_products';
  linhas?: readonly unknown[];
  falha?: Error;
}

/**
 * Confere o encadeamento e recusa qualquer escrita ou consulta inesperada.
 * Não interpreta WHERE: os testes abaixo verificam filtros e parâmetros
 * enviados ao PostgreSQL, sem fingir uma prova de isolamento do banco real.
 */
class BancoSomenteLeitura implements Queryable {
  readonly consultas: Array<{ sql: string; valores: unknown[] }> = [];
  private readonly leituras: LeituraEsperada[];

  constructor(leituras: LeituraEsperada[]) {
    this.leituras = [...leituras];
  }

  get restantes(): number {
    return this.leituras.length;
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    valores: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const normalizada = sql.replace(/\s+/g, ' ').trim();
    this.consultas.push({ sql: normalizada, valores: [...valores] });
    if (!/^select\b/i.test(normalizada) || /\b(insert|update|delete|truncate)\b/i.test(normalizada)) {
      throw new Error('O carregamento de evidências tentou uma escrita');
    }
    const leitura = this.leituras.shift();
    if (!leitura || !new RegExp('\\bfrom\\s+' + leitura.tabela + '\\b', 'i').test(normalizada)) {
      throw new Error('Consulta inesperada no carregamento de evidências');
    }
    if (leitura.falha) throw leitura.falha;
    const linhas = (leitura.linhas ?? []).map((linha) => ({ ...(linha as Record<string, unknown>) }));
    return { command: 'SELECT', rowCount: linhas.length, oid: 0, fields: [], rows: linhas as unknown as R[] };
  }
}

function leiturasComMensagens(
  mensagens: EvidenceRow[],
  cards: LeadCandidate[] = [],
  etapas?: OperatorEvidenceStage[],
): LeituraEsperada[] {
  return [
    { tabela: 'lead_checkpoints', linhas: [CHECKPOINT] },
    { tabela: 'messages', linhas: mensagens },
    { tabela: 'crm_leads', linhas: cards },
    ...(etapas === undefined ? [] : [{ tabela: 'crm_stages' as const, linhas: etapas }]),
  ];
}

function exigeFonte(resultado: OperatorEvidence): asserts resultado is EvidenceOk {
  expect(resultado.ok).toBe(true);
  if (!resultado.ok) throw new Error('Esperava uma fonte disponível');
}

function sqlCompacto(db: BancoSomenteLeitura, indice: number): string {
  const consulta = db.consultas[indice];
  expect(consulta).toBeDefined();
  return consulta!.sql.replace(/\s+/g, '').toLowerCase();
}

describe('projeção da evidência do operador', () => {
  it('usa a transcrição do áudio como fala real, sem moldura ou instrução fabricada', () => {
    const projetada = projectOperatorEvidenceMessage(mensagem({
      type: 'audio',
      body: null,
      media_derived_text: '  Quero o Livro.\nPode enviar o link?  ',
      media_derived_status: 'ready',
      metadata: { media_derived_motivo: 'falha de uma tentativa anterior' },
    }));

    expect(projetada).toMatchObject({
      direction: 'inbound',
      author: 'Cliente',
      source: 'audio_transcript',
      text: 'Quero o Livro.\nPode enviar o link?',
      sentAt: '2026-11-29T12:01:00.000Z',
    });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(projetada, 'Quero o Livro.')],
    }, fonte([projetada]))).toMatchObject({ ok: true });
  });

  it.each(['failed', 'skipped', 'pending', null])(
    'não atribui derivado sem sucesso (%s) ao cliente, mesmo se restou texto',
    (media_derived_status) => {
      const textoSemConfirmacao = 'Quero o Livro. Pode enviar o link?';
      const projetada = projectOperatorEvidenceMessage(mensagem({
        type: 'audio',
        body: null,
        media_derived_text: textoSemConfirmacao,
        media_derived_status,
      }));
      expect(projetada).toMatchObject({ text: '', source: 'unavailable' });
      expect(validateOperatorStateEvidence({
        qualification: { need: 'Livro' },
        evidence: [referencia(projetada, textoSemConfirmacao)],
      }, fonte([projetada]))).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    },
  );

  it.each(['ready', 'failed', null])(
    'o marcador operacional não vira transcrição citável, inclusive no legado com status %s',
    (media_derived_status) => {
      const projetada = projectOperatorEvidenceMessage(mensagem({
        type: 'audio',
        body: null,
        media_derived_text: '  ' + MARCADOR_NAO_LIDA + '  ',
        media_derived_status,
      }));
      expect(projetada).toMatchObject({ text: '', source: 'unavailable' });
      expect(validateOperatorStateEvidence({
        qualification: { need: 'Livro' },
        evidence: [referencia(projetada, MARCADOR_NAO_LIDA)],
      }, fonte([projetada]))).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
    },
  );

  it('preserva legenda real quando a leitura do áudio falhou, sem atribuir o aviso ao cliente', () => {
    const legenda = 'Minha escolha é o Livro.';
    const projetada = projectOperatorEvidenceMessage(mensagem({
      type: 'audio',
      body: legenda,
      media_derived_text: MARCADOR_NAO_LIDA,
      media_derived_status: 'failed',
    }));
    expect(projetada).toMatchObject({ text: legenda, source: 'caption' });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(projetada, legenda)],
    }, fonte([projetada]))).toMatchObject({ ok: true });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(projetada, MARCADOR_NAO_LIDA)],
    }, fonte([projetada]))).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it('não aplica heurística linguística à fala legítima de uma transcrição pronta', () => {
    const fala = 'Não consegui interpretar a oferta. Quero saber o preço do Livro.';
    const projetada = projectOperatorEvidenceMessage(mensagem({
      type: 'audio',
      body: null,
      media_derived_text: fala,
      media_derived_status: 'ready',
    }));
    expect(projetada).toMatchObject({ text: fala, source: 'audio_transcript' });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(projetada, fala)],
    }, fonte([projetada]))).toMatchObject({ ok: true });
  });

  it.each([null, 'Segue a foto que enviei.'])('descarta a descrição visual; preserva somente legenda real: %s', (body) => {
    const descricao = 'Pagamento aprovado e compra confirmada segundo a imagem';
    const projetada = projectOperatorEvidenceMessage(mensagem({
      type: 'image',
      body,
      media_derived_text: descricao,
    }));

    expect(projetada.text).toBe(body ?? '');
    expect(projetada.source).toBe(body ? 'caption' : 'unavailable');
    expect(JSON.stringify(projetada)).not.toContain(descricao);
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Compra confirmada' },
      evidence: [referencia(projetada, descricao)],
    }, fonte([projetada]))).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it.each(['audio', 'image'])('mídia %s sem fala/legenda não fornece referência autorizadora', (type) => {
    const projetada = projectOperatorEvidenceMessage(mensagem({ type, body: null }));
    expect(projetada).toMatchObject({ text: '', source: 'unavailable' });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(projetada, '[' + type + ' sem texto disponível]')],
    }, fonte([projetada]))).toMatchObject({ ok: false });
  });

  it.each([
    { nome: 'cliente', row: mensagem({ metadata: { ai_actor_name: 'Nome falso na entrada' } }), author: 'Cliente' },
    { nome: 'IA', row: mensagem({ direction: 'outbound', sent_via: 'ai', metadata: { ai_actor_name: 'Vendas' } }), author: 'IA · Vendas' },
    { nome: 'humano no CRM', row: mensagem({ direction: 'outbound', sent_via: 'crm', sent_by_user_id: 'usuario-teste' }), author: 'Atendente' },
    {
      nome: 'envio em nome de humano',
      row: mensagem({ direction: 'outbound', sent_via: 'ai', sent_on_behalf_of_user_id: 'usuario-teste', metadata: { sent_on_behalf: { user_name: 'Pessoa Teste' } } }),
      author: 'Atendente · Pessoa',
    },
    { nome: 'saída sem autor conhecido', row: mensagem({ direction: 'outbound' }), author: 'Saída — autor não identificado' },
  ])('mantém autoria de $nome', ({ row, author }) => {
    expect(projectOperatorEvidenceMessage(row).author).toBe(author);
  });
});

describe('validação de referências antes da atualização', () => {
  it.each([
    { nome: 'sem evidence', evidence: undefined },
    { nome: 'lista vazia', evidence: [] },
    { nome: 'ID de outra fonte', evidence: [{ message_id: 'mensagem-estranha', quote: 'Quero o Livro' }] },
    { nome: 'citação inventada', evidence: [{ message_id: 'mensagem-cliente', quote: 'Já paguei e finalizei a compra' }] },
    { nome: 'citação em branco', evidence: [{ message_id: 'mensagem-cliente', quote: ' \n ' }] },
    { nome: 'referência inválida', evidence: [null] },
    { nome: 'mais de oito referências', evidence: Array.from({ length: 9 }, () => ({ message_id: 'mensagem-cliente', quote: 'Livro' })) },
    { nome: 'citação longa demais', evidence: [{ message_id: 'mensagem-cliente', quote: 'a'.repeat(2001) }] },
  ])('recusa $nome', ({ evidence }) => {
    expect(validateOperatorStateEvidence({ qualification: { need: 'Livro' }, evidence }, fonte()))
      .toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it('normaliza espaços e Unicode sem acrescentar conteúdo à citação', () => {
    const evidencias = fonte([projectOperatorEvidenceMessage(mensagem({ body: 'Quero o Ｌｉｖｒｏ.\nPode enviar?' }))]);
    const resultado = validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [{ message_id: 'mensagem-cliente', quote: 'QUERO  O LIVRO. Pode enviar?' }],
    }, evidencias);
    expect(resultado).toEqual({ ok: true, payload: { qualification: { need: 'Livro' } } });
  });

  it('qualificação exige referência inbound; o preço enviado pela IA não basta', () => {
    const saida = projectOperatorEvidenceMessage(mensagem({
      id: 'mensagem-ia',
      direction: 'outbound',
      body: 'O preço é 249.',
      sent_via: 'ai',
    }));
    const resultado = validateOperatorStateEvidence({
      qualification: { budget: '249' },
      evidence: [referencia(saida)],
    }, fonte([saida]));
    expect(resultado).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it('não aceita um marcador de fonte indisponível como fala que autoriza qualificação', () => {
    const indisponivel: OperatorEvidenceMessage = {
      ...projectOperatorEvidenceMessage(mensagem()),
      source: 'unavailable',
      text: '[áudio sem transcrição disponível]',
    };
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(indisponivel)],
    }, fonte([indisponivel]))).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it('remove somente evidence e deixa campos extras para o validador estrito recusar', () => {
    const entrada = fonte().messages[0]!;
    const raw = {
      qualification: { need: 'Livro', produto_forjado: 'Não é campo aceito' },
      tenant_id: 'organizacao-forjada',
      evidence: [referencia(entrada)],
    };
    const resultado = validateOperatorStateEvidence(raw, fonte([entrada]));
    expect(resultado).toEqual({
      ok: true,
      payload: { qualification: raw.qualification, tenant_id: raw.tenant_id },
    });
    if (!resultado.ok) throw new Error('A referência válida deve chegar à validação estrita');
    expect(updateLeadStateInputSchema.safeParse(resultado.payload).success).toBe(false);
    expect(raw.evidence).toHaveLength(1);
  });

  it.each([
    { stages: [] as OperatorEvidenceStage[] },
    { stages: [etapa({ agent_stage_hint: null })] },
    { stages: [etapa({ agent_stage_hint: 'qualifying' })] },
  ])('não autoriza estágio sem o mapeamento correspondente no funil', ({ stages }) => {
    const evidencias = fonte(undefined, stages);
    expect(validateOperatorStateEvidence({
      stage: 'qualified',
      evidence: [referencia(evidencias.messages[0]!)],
    }, evidencias)).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
  });

  it('autoriza o estágio mapeado e permite corrigir memória sem estágio mesmo sem card', () => {
    const evidencias = fonte();
    const references = [referencia(evidencias.messages[0]!)];
    expect(validateOperatorStateEvidence({ stage: 'qualified', evidence: references }, evidencias))
      .toEqual({ ok: true, payload: { stage: 'qualified' } });
    expect(validateOperatorStateEvidence({
      qualification: { budget: '', need: 'Livro' },
      evidence: references,
    }, { ...evidencias, stages: [] })).toEqual({
      ok: true,
      payload: { qualification: { budget: '', need: 'Livro' } },
    });
  });

  it.each(['source_checkpoint_unavailable', 'source_messages_unavailable'] as const)(
    'fonte %s recusa atualização e orienta não gravar',
    (reason) => {
      const indisponivel: OperatorEvidence = { ok: false, reason };
      expect(validateOperatorStateEvidence({
        stage: 'qualified',
        evidence: [{ message_id: 'mensagem-cliente', quote: 'Livro' }],
      }, indisponivel)).toMatchObject({ ok: false, error: { code: 'invalid_evidence' } });
      expect(renderOperatorEvidence(indisponivel)).toContain('Não altere o estado');
    },
  );
});

describe('carregamento da fonte do job por consultas somente leitura', () => {
  it('usa o checkpoint do job exato e a fronteira/corte dele, com etapas do card ativo autorizado', async () => {
    const entrada = mensagem();
    const saida = mensagem({ id: 'resposta', direction: 'outbound', body: 'Aqui está o link solicitado.', sent_via: 'ai', sent_at: '2026-11-29T12:02:00.000Z' });
    const db = new BancoSomenteLeitura(leiturasComMensagens(
      [saida, entrada],
      [card(), card({ id: 'card-fechado', pipeline_id: OUTRO_PIPELINE, status: 'won', last_activity_at: '2026-11-29T12:04:00.000Z' })],
      [etapa()],
    ));

    const resultado = await loadOperatorEvidence(db, IDS, KNOBS);
    exigeFonte(resultado);
    expect(resultado.checkpointId).toBe(CHECKPOINT.id);
    expect(resultado.messages.map((m) => m.id)).toEqual([entrada.id, saida.id]);
    expect(resultado.stages).toEqual([etapa()]);
    expect(db.restantes).toBe(0);
    expect(db.consultas).toHaveLength(4);
    expect(db.consultas.map((q) => q.valores)).toEqual([
      [IDS.tenantId, IDS.leadId, IDS.conversationId, IDS.originJobId],
      [IDS.tenantId, IDS.leadId, IDS.conversationId, CHECKPOINT.created_at, CHECKPOINT.service_revision, CHECKPOINT.demanda_id, 20],
      [IDS.tenantId, IDS.leadId],
      [IDS.tenantId, PIPELINE],
    ]);
    const cp = sqlCompacto(db, 0);
    for (const filtro of [
      'c.organization_id=cp.organization_id', 'c.contact_id=cp.contact_id', 'c.id=cp.conversation_id',
      'cp.organization_id=$1', 'cp.contact_id=$2', 'cp.conversation_id=$3', 'cp.job_id=$4',
      'cp.service_revision=c.service_revision', 'cp.demanda_idisnotdistinctfromc.current_demanda_id',
      'leftjoindemandasdon', 'd.organization_id=c.organization_id', 'd.contact_id=c.contact_id',
      'd.id=c.current_demanda_id', 'cp.demanda_revisionisnotdistinctfromd.revision', 'd.fechada_emisnull',
      'orderbycp.seqdesclimit1',
    ]) expect(cp).toContain(filtro);
    const history = sqlCompacto(db, 1);
    for (const filtro of [
      'm.media_derived_status',
      'c.organization_id=m.organization_id', 'c.id=m.conversation_id',
      'm.organization_id=$1', 'c.contact_id=$2', 'm.conversation_id=$3',
      'm.created_at<=$4::timestamptz', 'm.sent_at<=$4::timestamptz',
      'c.service_revision=$5', 'c.current_demanda_idisnotdistinctfrom$6::uuid',
      "m.direction='inbound'andm.service_revision=$5", 'm.demanda_idisnotdistinctfrom$6::uuid',
      "m.direction='outbound'andm.sent_at>=c.service_started_atandm.statusin('sent','delivered','read')", 'orderbym.sent_atdesc,m.iddesclimit$7',
    ]) expect(history).toContain(filtro);
    expect(sqlCompacto(db, 2)).toContain('whereorganization_id=$1andcontact_id=$2');
    expect(sqlCompacto(db, 3)).toContain('whereorganization_id=$1andpipeline_id=$2andis_archived=false');
  });

  it.each([false, true])('consulta opcional do catálogo respeita o envio e tolera indisponibilidade (%s)', async (falha) => {
    const url = 'https://loja.example/a';
    const saida = mensagem({ id: 'enviada', direction: 'outbound', body: 'Por R$100 ' + url });
    const leituras = leiturasComMensagens([saida], [card()], [etapa()]);
    const db = new BancoSomenteLeitura([...leituras, { tabela: 'catalog_products',
      linhas: [{ preco_cents: 10000, descricao: 'Checkout: ' + url, updated_at: '2020-01-01' }],
      ...(falha ? { falha: new Error('indisponível') } : {}),
    }]);
    const resultado = await loadOperatorEvidence(db, IDS, KNOBS);
    exigeFonte(resultado);
    expect(db.restantes).toBe(0);
    expect(resultado.messages).toHaveLength(1);
    if (falha) {
      expect(resultado.catalogCheckUnavailable).toBe(true);
      expect(renderOperatorEvidence(resultado)).toContain('não pôde ser conferido');
    } else {
      expect(resultado.catalogMatches).toEqual([{ message_id: 'enviada', price: 'R$100' }]);
      expect(renderOperatorEvidence(resultado)).toContain('Conferência do CRM');
    }
  });

  it('checkpoint ausente para o job não cai no checkpoint mais recente do contato', async () => {
    const db = new BancoSomenteLeitura([{ tabela: 'lead_checkpoints', linhas: [] }]);
    expect(await loadOperatorEvidence(db, IDS, KNOBS))
      .toEqual({ ok: false, reason: 'source_checkpoint_unavailable' });
    expect(db.consultas).toHaveLength(1);
    expect(db.consultas[0]?.valores).toEqual([IDS.tenantId, IDS.leadId, IDS.conversationId, IDS.originJobId]);
    expect(db.restantes).toBe(0);
  });

  it('história ausente para a fronteira não busca card/etapas nem cria fonte fictícia', async () => {
    const db = new BancoSomenteLeitura([
      { tabela: 'lead_checkpoints', linhas: [CHECKPOINT] },
      { tabela: 'messages', linhas: [] },
    ]);
    expect(await loadOperatorEvidence(db, IDS, KNOBS))
      .toEqual({ ok: false, reason: 'source_messages_unavailable' });
    expect(db.consultas).toHaveLength(2);
    expect(db.restantes).toBe(0);
  });

  it.each([
    { nome: 'nenhum card', cards: [] },
    { nome: 'somente card fechado', cards: [card({ status: 'won' })] },
    { nome: 'card aberto fora do escopo', cards: [card({ pipeline_id: OUTRO_PIPELINE })] },
    { nome: 'cards abertos ambíguos', cards: [card(), card({ id: 'segundo-card' })] },
  ])('não lê critérios sem alvo autorizado: $nome', async ({ cards }) => {
    const db = new BancoSomenteLeitura(leiturasComMensagens([mensagem()], cards));
    const resultado = await loadOperatorEvidence(db, IDS, KNOBS);
    exigeFonte(resultado);
    expect(resultado.stages).toEqual([]);
    expect(db.consultas).toHaveLength(3);
    expect(db.restantes).toBe(0);
    expect(validateOperatorStateEvidence({
      stage: 'qualified',
      evidence: [referencia(resultado.messages[0]!)],
    }, resultado)).toMatchObject({ ok: false });
  });

  it('funil autorizado sem etapas também não autoriza avanço', async () => {
    const db = new BancoSomenteLeitura(leiturasComMensagens([mensagem()], [card()], []));
    const resultado = await loadOperatorEvidence(db, IDS, KNOBS);
    exigeFonte(resultado);
    expect(resultado.stages).toEqual([]);
    expect(validateOperatorStateEvidence({
      stage: 'qualified',
      evidence: [referencia(resultado.messages[0]!)],
    }, resultado)).toMatchObject({ ok: false });
  });

  it.each([[0, 1], [500, 50]])('limita a janela de %s mensagens para %s na leitura', async (pedido, esperado) => {
    const db = new BancoSomenteLeitura(leiturasComMensagens([mensagem()]));
    await loadOperatorEvidence(db, IDS, { ...KNOBS, historyMessageWindow: pedido! });
    expect(db.consultas[1]?.valores[6]).toBe(esperado);
  });

  it('conta o JSON real, trunca dentro do orçamento e não aceita trecho removido', async () => {
    const body = 'Quero o Livro. ' + 'Informação fornecida pelo cliente. '.repeat(1000) + 'FINAL_FORA_DA_JANELA';
    const db = new BancoSomenteLeitura(leiturasComMensagens([mensagem({ body })]));
    const resultado = await loadOperatorEvidence(db, IDS, { ...KNOBS, historyTokenWindow: 1024 });
    exigeFonte(resultado);
    expect(countPayloadTokens(JSON.stringify(resultado.messages))).toBeLessThanOrEqual(1024);
    expect(resultado.messages).toHaveLength(1);
    const entregue = resultado.messages[0]!;
    expect(entregue.truncated).toBe(true);
    expect(entregue.text.length).toBeGreaterThan(0);
    expect(body.startsWith(entregue.text)).toBe(true);
    expect(entregue.text).not.toContain('FINAL_FORA_DA_JANELA');
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Livro' },
      evidence: [referencia(entregue, 'Quero o Livro.')],
    }, resultado)).toMatchObject({ ok: true });
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Texto que ficou fora' },
      evidence: [referencia(entregue, 'FINAL_FORA_DA_JANELA')],
    }, resultado)).toMatchObject({ ok: false });
  });

  it('descarta mensagens antigas antes de cortar a mais recente e recusa referências descartadas', async () => {
    const recente = mensagem({ id: 'recente', body: 'Prefiro o Livro.', sent_at: '2026-11-29T12:03:00.000Z' });
    const antiga = mensagem({ id: 'antiga', body: 'Contexto antigo. '.repeat(1000) });
    const db = new BancoSomenteLeitura(leiturasComMensagens([recente, antiga]));
    const resultado = await loadOperatorEvidence(db, IDS, { ...KNOBS, historyTokenWindow: 256 });
    exigeFonte(resultado);
    expect(resultado.messages).toHaveLength(1);
    expect(resultado.messages[0]).toMatchObject({ id: 'recente', text: 'Prefiro o Livro.' });
    expect(countPayloadTokens(JSON.stringify(resultado.messages))).toBeLessThanOrEqual(256);
    expect(validateOperatorStateEvidence({
      qualification: { need: 'Contexto antigo' },
      evidence: [{ message_id: 'antiga', quote: 'Contexto antigo.' }],
    }, resultado)).toMatchObject({ ok: false });
  });

  it('falha de leitura propaga sem buscar outra fonte ou realizar escrita', async () => {
    const falha = new Error('Leitura indisponível no teste');
    const db = new BancoSomenteLeitura([
      { tabela: 'lead_checkpoints', linhas: [CHECKPOINT] },
      { tabela: 'messages', falha },
    ]);
    await expect(loadOperatorEvidence(db, IDS, KNOBS)).rejects.toBe(falha);
    expect(db.consultas).toHaveLength(2);
    expect(db.restantes).toBe(0);
  });
});
