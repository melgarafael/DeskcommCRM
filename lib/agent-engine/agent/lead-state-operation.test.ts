import type { QueryResult, QueryResultRow } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CrmEdgeConfig } from '../edge/crm/mcp-client';
import type { MirrorResult } from '../edge/crm/move-lead-stage';
import type { Queryable } from '../queue/queue';
import type { LeadStage, LeadStateRow } from './lead-state';
import { applyLeadStateUpdateAndMirror } from './lead-state-operation';

const espelho = vi.hoisted(() => ({
  mover: vi.fn(),
  avisar: vi.fn(),
}));

vi.mock('../edge/crm/move-lead-stage', () => ({
  mirrorLeadStageToCrm: espelho.mover,
  abreAvisoDoEspelhoRecusado: espelho.avisar,
}));

const IDS = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  leadId: '22222222-2222-4222-8222-222222222222',
  jobId: '33333333-3333-4333-8333-333333333333',
};
const PIPELINES = ['44444444-4444-4444-8444-444444444444'];
const NEGOCIO_ID = '55555555-5555-4555-8555-555555555555';
const CRM = { supabase: {} } as CrmEdgeConfig;
const AGORA = new Date('2026-11-29T12:00:00.000Z');

function estado(stage: LeadStage = 'qualifying'): LeadStateRow {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    organization_id: IDS.tenantId,
    contact_id: IDS.leadId,
    stage,
    qualification: { budget: 'Preferência colocada no campo errado', authority: 'Decide a compra' },
    next_action: 'Aguardar escolha do produto',
    next_action_seq: 4,
    updated_at: AGORA,
  };
}

function copia(linha: LeadStateRow): LeadStateRow {
  return { ...linha, qualification: { ...linha.qualification }, updated_at: new Date(linha.updated_at) };
}

interface TransicaoGravada {
  organization_id: string;
  contact_id: string;
  job_id: string | null;
  from_stage: LeadStage;
  to_stage: LeadStage;
  reason: string | null;
}

/**
 * Simula somente a persistência, não o grafo nem o merge de qualificação.
 * O aplicador real entrega o JSON final e escolhe UPSERT ou CTE com histórico.
 * SQL desconhecido falha para não virar uma escrita aceita por acidente.
 */
class BancoEmMemoria implements Queryable {
  atual: LeadStateRow | null;
  readonly consultas: Array<{ sql: string; valores: unknown[] }> = [];
  readonly escritas: unknown[][] = [];
  readonly transicoes: TransicaoGravada[] = [];
  falhaNaLeitura: Error | null = null;
  falhaNaEscrita: Error | null = null;

  constructor(inicial: LeadStateRow | null = estado()) {
    this.atual = inicial === null ? null : copia(inicial);
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    valores: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const normalizada = sql.replace(/\s+/g, ' ').trim();
    this.consultas.push({ sql: normalizada, valores: [...valores] });

    const resultado = (linhas: LeadStateRow[], command: string): QueryResult<R> => ({
      command,
      rowCount: linhas.length,
      oid: 0,
      fields: [],
      rows: linhas.map(copia) as unknown as R[],
    });

    if (normalizada === 'select * from lead_state where organization_id = $1 and contact_id = $2') {
      if (this.falhaNaLeitura) throw this.falhaNaLeitura;
      const pertence =
        this.atual?.organization_id === valores[0] && this.atual?.contact_id === valores[1];
      return resultado(pertence && this.atual ? [this.atual] : [], 'SELECT');
    }

    const comTransicao = normalizada.startsWith('with up as (');
    const upsert = normalizada.startsWith('insert into lead_state (');
    if (
      (!comTransicao && !upsert) ||
      !normalizada.includes('on conflict (organization_id, contact_id) do update') ||
      !normalizada.includes('returning *') ||
      (comTransicao && !normalizada.includes('insert into lead_state_transitions ')) ||
      valores.length !== (comTransicao ? 9 : 6)
    ) {
      throw new Error('SQL inesperado no banco em memória');
    }
    if (this.falhaNaEscrita) throw this.falhaNaEscrita;

    const [organizationId, contactId, stage, qualification, nextAction, reescreveu] = valores;
    if (
      typeof organizationId !== 'string' ||
      typeof contactId !== 'string' ||
      typeof stage !== 'string' ||
      typeof qualification !== 'string' ||
      (nextAction !== null && typeof nextAction !== 'string') ||
      typeof reescreveu !== 'boolean'
    ) {
      throw new Error('Parâmetros inválidos para a persistência');
    }
    const existente =
      this.atual?.organization_id === organizationId && this.atual.contact_id === contactId
        ? this.atual
        : null;
    this.atual = {
      ...estado(),
      id: existente?.id ?? '77777777-7777-4777-8777-777777777777',
      organization_id: organizationId,
      contact_id: contactId,
      stage: stage as LeadStage,
      qualification: JSON.parse(qualification) as Record<string, string>,
      next_action: nextAction,
      next_action_seq: (existente?.next_action_seq ?? 0) + (reescreveu ? 1 : 0),
      updated_at: new Date(AGORA.getTime() + this.escritas.length + 1),
    };
    this.escritas.push([...valores]);
    if (comTransicao) {
      this.transicoes.push({
        organization_id: organizationId,
        contact_id: contactId,
        job_id: valores[6] as string | null,
        from_stage: valores[7] as LeadStage,
        to_stage: stage as LeadStage,
        reason: valores[8] as string | null,
      });
    }
    return resultado([this.atual], comTransicao ? 'SELECT' : 'INSERT');
  }
}

function opcoes() {
  return { pipelineIds: [...PIPELINES], idioma: 'pt-BR' as const, log: { warn: vi.fn() } };
}

beforeEach(() => {
  espelho.mover.mockReset().mockResolvedValue({ ok: true });
  espelho.avisar.mockReset().mockResolvedValue(undefined);
});

describe('atualização canônica do estado com espelho no CRM', () => {
  it.each([
    ['new', 'won'],
    ['qualifying', 'negotiating'],
    ['qualifying', 'contacted'],
    ['won', 'negotiating'],
  ] as const)('recusa %s → %s sem gravar nem espelhar', async (de, para) => {
    const db = new BancoEmMemoria(estado(de));
    const antes = copia(db.atual!);
    const options = opcoes();

    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { stage: para, qualification: { need: 'Não pode ser gravado parcialmente' } },
      options,
    );

    expect(resultado).toMatchObject({ ok: false, error: { code: 'invalid_transition' } });
    expect(db.consultas).toHaveLength(1);
    expect(db.escritas).toEqual([]);
    expect(db.transicoes).toEqual([]);
    expect(db.atual).toEqual(antes);
    expect(espelho.mover).not.toHaveBeenCalled();
    expect(espelho.avisar).not.toHaveBeenCalled();
    expect(options.log.warn).not.toHaveBeenCalled();
  });

  it('grava o avanço antes de espelhar e preserva organização, contato, job, funil e motivo', async () => {
    const db = new BancoEmMemoria();
    const options = opcoes();
    const reason = 'Necessidade e condições confirmadas na conversa';
    const nextAction = 'Enviar os detalhes do produto escolhido';
    espelho.mover.mockImplementation(async () => {
      expect(db.atual?.stage).toBe('qualified');
      expect(db.escritas).toHaveLength(1);
      expect(db.transicoes).toHaveLength(1);
      return { ok: true };
    });

    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { stage: 'qualified', qualification: { need: 'Livro' }, next_action: nextAction, reason },
      options,
    );

    expect(resultado).toMatchObject({
      ok: true,
      transition: { from: 'qualifying', to: 'qualified', reason },
      state: { stage: 'qualified', next_action: nextAction, next_action_seq: 5 },
    });
    expect(db.atual).toMatchObject({
      organization_id: IDS.tenantId,
      contact_id: IDS.leadId,
      qualification: { ...estado().qualification, need: 'Livro' },
      stage: 'qualified',
    });
    expect(db.transicoes).toEqual([{
      organization_id: IDS.tenantId,
      contact_id: IDS.leadId,
      job_id: IDS.jobId,
      from_stage: 'qualifying',
      to_stage: 'qualified',
      reason,
    }]);
    expect(espelho.mover).toHaveBeenCalledExactlyOnceWith(db, CRM, {
      tenantId: IDS.tenantId,
      leadId: IDS.leadId,
      toStage: 'qualified',
      pipelineIds: PIPELINES,
      reason,
    });
    expect(espelho.avisar).not.toHaveBeenCalled();
    expect(options.log.warn).not.toHaveBeenCalled();
  });

  it.each([false, true])('corrige budget/need sem espelho, com estágio explícito: %s', async (explicito) => {
    const db = new BancoEmMemoria();
    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { ...(explicito ? { stage: 'qualifying' } : {}), qualification: { budget: '', need: 'Livro' } },
      opcoes(),
    );

    expect(resultado).toMatchObject({ ok: true, transition: null, state: { stage: 'qualifying' } });
    expect(db.atual).toMatchObject({
      qualification: { budget: '', need: 'Livro', authority: 'Decide a compra' },
      next_action: 'Aguardar escolha do produto',
      next_action_seq: 4,
    });
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]).toHaveLength(6);
    expect(db.transicoes).toEqual([]);
    expect(espelho.mover).not.toHaveBeenCalled();
    expect(espelho.avisar).not.toHaveBeenCalled();
  });

  it('reiterar o estágio não duplica histórico nem remexe o card após movimento humano', async () => {
    const db = new BancoEmMemoria();
    const options = opcoes();
    let etapaDoCard = 'Qualificação';
    espelho.mover.mockImplementation(async () => {
      etapaDoCard = 'Apresentação';
      return { ok: true };
    });
    await applyLeadStateUpdateAndMirror(db, CRM, IDS, { stage: 'qualified' }, options);
    expect(etapaDoCard).toBe('Apresentação');
    etapaDoCard = 'Revisão escolhida pela equipe';

    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { stage: 'qualified' },
      options,
    );

    expect(resultado).toMatchObject({ ok: true, transition: null, state: { stage: 'qualified' } });
    expect(db.transicoes).toHaveLength(1);
    expect(espelho.mover).toHaveBeenCalledTimes(1);
    expect(etapaDoCard).toBe('Revisão escolhida pela equipe');
    expect(espelho.avisar).not.toHaveBeenCalled();
  });

  it('rejeita budget null antes de consultar e preserva a qualificação', async () => {
    const db = new BancoEmMemoria();
    const antes = copia(db.atual!);
    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { qualification: { budget: null } },
      opcoes(),
    );

    expect(resultado).toMatchObject({ ok: false, error: { code: 'invalid_payload' } });
    expect(db.consultas).toEqual([]);
    expect(db.atual).toEqual(antes);
    expect(espelho.mover).not.toHaveBeenCalled();
    expect(espelho.avisar).not.toHaveBeenCalled();
  });

  const recusas: Array<Extract<MirrorResult, { ok: false }>> = [
    { ok: false, reason: 'fora_do_escopo', detail: 'Funil não autorizado' },
    {
      ok: false,
      reason: 'campos_obrigatorios',
      detail: 'Falta uma informação exigida',
      negocioId: NEGOCIO_ID,
      stageName: 'Apresentação',
    },
    {
      ok: false,
      reason: 'crm_error',
      detail: 'Falha de escrita do espelho',
      negocioId: NEGOCIO_ID,
      stageName: 'Apresentação',
    },
    { ok: false, reason: 'human_conflict', detail: 'A equipe moveu o card durante a operação' },
  ];

  it.each(recusas)('mantém o avanço e delega o aviso de $reason com as referências corretas', async (recusa) => {
    const db = new BancoEmMemoria();
    const options = { ...opcoes(), idioma: 'es' as const };
    espelho.mover.mockResolvedValue(recusa);

    const resultado = await applyLeadStateUpdateAndMirror(
      db,
      CRM,
      IDS,
      { stage: 'qualified' },
      options,
    );

    expect(resultado).toMatchObject({ ok: true, state: { stage: 'qualified' } });
    expect(db.atual?.stage).toBe('qualified');
    expect(db.transicoes).toHaveLength(1);
    expect(options.log.warn).toHaveBeenCalledExactlyOnceWith(
      'espelho de stage no CRM falhou — harness mantido',
      { to_stage: 'qualified', reason: recusa.reason },
    );
    expect(espelho.avisar).toHaveBeenCalledExactlyOnceWith(db, IDS.tenantId, {
      ...(recusa.negocioId !== undefined ? { negocioId: recusa.negocioId } : {}),
      motivo: recusa.reason,
      detalhe: recusa.detail,
      etapaDeDestino: 'qualified',
      ...(recusa.stageName !== undefined ? { etapaDoFunil: recusa.stageName } : {}),
      idioma: 'es',
    });
  });

  it.each(['leitura', 'escrita'] as const)('propaga a falha de %s sem executar o espelho', async (ponto) => {
    const db = new BancoEmMemoria();
    const antes = copia(db.atual!);
    const falha = new Error('Banco indisponível no teste');
    if (ponto === 'leitura') db.falhaNaLeitura = falha;
    else db.falhaNaEscrita = falha;

    await expect(
      applyLeadStateUpdateAndMirror(db, CRM, IDS, { stage: 'qualified' }, opcoes()),
    ).rejects.toBe(falha);

    expect(db.atual).toEqual(antes);
    expect(db.escritas).toEqual([]);
    expect(db.transicoes).toEqual([]);
    expect(espelho.mover).not.toHaveBeenCalled();
    expect(espelho.avisar).not.toHaveBeenCalled();
  });
});
