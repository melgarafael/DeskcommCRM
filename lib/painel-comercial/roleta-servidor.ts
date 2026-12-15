/**
 * A ROLETA NO SERVIDOR — ler o estado e executar as ações.
 *
 * Toda ação roda numa transação do pool do servidor, sob
 * `pg_advisory_xact_lock` da fila: duas confirmações ao mesmo tempo esperam uma
 * a outra, e a segunda recalcula o próximo sobre o que a primeira gravou (sem
 * isso, as duas dariam o lead da vez para a mesma pessoa).
 *
 * Os corretores NÃO são usuários do Manhattan (decisão de 12/12): são pessoas
 * da fila, na configuração. Atribuir NÃO troca o dono do lead (ele continua com
 * quem atende): grava o corretor nos campos do lead (`custom_fields.corretor_nome`,
 * `corretor_cv_id`, `corretor_fila`) pelo mesmo caminho atômico das outras
 * escritas de campo (`fn_lead_anotar_campos`, migration 0502), e uma atividade
 * no lead. O pool é do servidor (sem RLS); por isso a organização é o primeiro
 * filtro de toda consulta e vem SEMPRE da sessão (anti-pattern 10), e o papel
 * de quem age foi conferido pela rota antes de chegar aqui.
 *
 * O log é a atividade do lead (`crm_lead_activities`, `source_module =
 * 'roleta_comercial'`): a mesma linha conta a história na timeline e alimenta o
 * placar.
 */
import type pg from "pg";

import type { Db } from "@/lib/db";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { ActivityType } from "@/lib/leads/activity-vocabulary";
import { dataNoFuso, inicioDoDia } from "@/lib/relatorios/janela";

import { invalidarCacheDoPainel } from "./cache";
import { configDoSettings, type ConfigDoPainel, type FilaDaRoleta, type MembroDaFila } from "./config";
import { configTravada, emTransacao, gravarConfigTravada } from "./config-servidor";
import { filaDoLead } from "./empreendimento";
import {
  contaNaRoleta,
  placarDaFila,
  proximoDaFila,
  TIPOS_DA_ROLETA,
  type EventoDaRoleta,
  type TipoDaRoleta,
} from "./roleta";

/** `crm_lead_activities.source_module` das linhas da roleta. */
export const MODULO_DA_ROLETA = "roleta_comercial";
/** `crm_lead_activities.type` das linhas da roleta (vocabulário: `activity-vocabulary.ts`). */
export const ATIVIDADE_DA_ROLETA: ActivityType = "commercial_roulette";
export const MAX_MOTIVO = 200;
/** As chaves de `custom_fields` que a roleta escreve (e o ranking lê). */
export const CAMPO_CORRETOR_NOME = "corretor_nome";
export const CAMPO_CORRETOR_CV_ID = "corretor_cv_id";
export const CAMPO_CORRETOR_FILA = "corretor_fila";

export type CodigoDeErroDaRoleta =
  | "fila_inexistente"
  | "lead_inexistente"
  | "lead_fora_da_fila"
  | "ninguem_disponivel"
  | "proximo_mudou"
  | "corretor_invalido"
  | "motivo_obrigatorio"
  | "ja_tem_corretor";

const MENSAGENS: Record<CodigoDeErroDaRoleta, { status: number; mensagem: string }> = {
  fila_inexistente: { status: 404, mensagem: "Fila não encontrada." },
  lead_inexistente: { status: 404, mensagem: "Lead não encontrado." },
  lead_fora_da_fila: { status: 422, mensagem: "Este lead não é de um empreendimento desta fila." },
  ninguem_disponivel: { status: 409, mensagem: "Nenhum corretor disponível nesta fila." },
  proximo_mudou: { status: 409, mensagem: "O próximo da vez mudou. Confira a fila e tente de novo." },
  corretor_invalido: { status: 422, mensagem: "Corretor não está cadastrado nas filas." },
  motivo_obrigatorio: { status: 422, mensagem: "Informe o motivo." },
  ja_tem_corretor: {
    status: 409,
    mensagem: "Este lead já tem corretor; use Atribuir fora da roleta (com motivo).",
  },
};

export class ErroDaRoleta extends Error {
  readonly status: number;
  constructor(readonly codigo: CodigoDeErroDaRoleta) {
    super(MENSAGENS[codigo].mensagem);
    this.status = MENSAGENS[codigo].status;
  }
}

// ─── O log ──────────────────────────────────────────────────────────────────

interface LinhaDoLog {
  em: string;
  lead_id: string;
  por: string | null;
  payload: Record<string, unknown>;
}

const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

function eventoDaLinha(l: LinhaDoLog): (EventoDaRoleta & { fila_id: string }) | null {
  const tipo = l.payload.tipo;
  const corretor = texto(l.payload.corretor_id);
  const fila = texto(l.payload.fila_id);
  if (!corretor || !fila || !(TIPOS_DA_ROLETA as readonly unknown[]).includes(tipo)) return null;
  return { tipo: tipo as TipoDaRoleta, corretor_id: corretor, em: l.em, fila_id: fila };
}

async function eventosDaFila(
  client: pg.PoolClient,
  organizationId: string,
  filaId: string,
): Promise<EventoDaRoleta[]> {
  const { rows } = await client.query<LinhaDoLog>(
    `select to_char(performed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as em,
            lead_id::text as lead_id, performed_by_user_id::text as por, payload
       from public.crm_lead_activities
      where organization_id = $1 and type = $4 and source_module = $2 and payload->>'fila_id' = $3
      order by performed_at`,
    [organizationId, MODULO_DA_ROLETA, filaId, ATIVIDADE_DA_ROLETA],
  );
  return rows.map(eventoDaLinha).filter((e): e is EventoDaRoleta & { fila_id: string } => e !== null);
}

// ─── As ações ───────────────────────────────────────────────────────────────

export type AcaoDaRoleta =
  | { acao: "atribuir"; fila_id: string; lead_id: string; esperado_id?: string | null }
  | { acao: "pular"; fila_id: string; lead_id: string; pulado_id: string; motivo?: string | null }
  | { acao: "manual"; fila_id: string; lead_id: string; corretor_id: string; motivo: string };

export interface ResultadoDaRoleta {
  tipo: TipoDaRoleta;
  lead_id: string;
  fila_id: string;
  corretor_id: string;
  corretor: string;
  pulado_id: string | null;
  corretor_anterior: string | null;
}

/** Toda pessoa cadastrada em alguma fila (a atribuição manual pode usar qualquer uma). */
function pessoaDasFilas(config: ConfigDoPainel, id: string): MembroDaFila | null {
  for (const f of config.filas) {
    const m = f.membros.find((x) => x.id === id);
    if (m) return m;
  }
  return null;
}

const ROTULO_DO_TIPO: Record<TipoDaRoleta, string> = {
  roleta: "roleta",
  pulo: "roleta, pulou",
  manual: "fora da roleta",
};

export async function executarAcaoDaRoleta(
  pool: pg.Pool,
  entrada: { organizationId: string; actorUserId: string; agora: Date } & AcaoDaRoleta,
): Promise<ResultadoDaRoleta> {
  const { organizationId: org } = entrada;
  const gravado = await emTransacao(pool, async (client) => {
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
      `${MODULO_DA_ROLETA}:${org}:${entrada.fila_id}`,
    ]);

    // Sem `for update` na organização: a trava da fila já serializa as
    // atribuições, e prender a linha de `organizations` seguraria qualquer
    // outra tela que salve configurações.
    const { rows: orgs } = await client.query<{ settings: unknown }>(
      `select settings from public.organizations where id = $1`,
      [org],
    );
    const config = orgs[0] ? configDoSettings(orgs[0].settings) : null;
    const fila = config?.filas.find((f) => f.id === entrada.fila_id);
    if (!config || !fila) throw new ErroDaRoleta("fila_inexistente");

    const { rows: leads } = await client.query<{
      id: string;
      contact_id: string | null;
      pipeline_id: string | null;
      tags: string[] | null;
      anterior: string | null;
      tem_fila: boolean;
    }>(
      `select id::text as id, contact_id::text as contact_id, pipeline_id::text as pipeline_id, tags,
              custom_fields->>$3 as anterior,
              nullif(trim(coalesce(custom_fields->>$4, '')), '') is not null as tem_fila
         from public.crm_leads
        where organization_id = $1 and id = $2
        for update`,
      [org, entrada.lead_id, CAMPO_CORRETOR_NOME, CAMPO_CORRETOR_FILA],
    );
    const lead = leads[0];
    if (!lead) throw new ErroDaRoleta("lead_inexistente");
    if (filaDoLead(lead, config.filas)?.id !== fila.id) throw new ErroDaRoleta("lead_fora_da_fila");
    // Reatribuir pela roleta daria um segundo ponto pelo mesmo lead. Quem já tem
    // corretor só troca pela via manual, com motivo e sem ponto.
    if (entrada.acao !== "manual" && lead.tem_fila) throw new ErroDaRoleta("ja_tem_corretor");

    const placar = placarDaFila(fila, await eventosDaFila(client, org, fila.id), entrada.agora);
    const proximo = proximoDaFila(placar);

    let tipo: TipoDaRoleta;
    let destino: MembroDaFila | null;
    let pulado: MembroDaFila | null = null;
    let motivo: string | null = null;
    if (entrada.acao === "atribuir") {
      if (!proximo) throw new ErroDaRoleta("ninguem_disponivel");
      if (entrada.esperado_id && entrada.esperado_id !== proximo.id) throw new ErroDaRoleta("proximo_mudou");
      tipo = "roleta";
      destino = fila.membros.find((m) => m.id === proximo.id) ?? null;
    } else if (entrada.acao === "pular") {
      // Pula-se o próximo da vez: ele não ganha ponto e continua sendo o próximo.
      if (!proximo || proximo.id !== entrada.pulado_id) throw new ErroDaRoleta("proximo_mudou");
      const seguinte = proximoDaFila(placar, [entrada.pulado_id]);
      if (!seguinte) throw new ErroDaRoleta("ninguem_disponivel");
      tipo = "pulo";
      destino = fila.membros.find((m) => m.id === seguinte.id) ?? null;
      pulado = fila.membros.find((m) => m.id === entrada.pulado_id) ?? null;
      motivo = texto(entrada.motivo)?.trim().slice(0, MAX_MOTIVO) ?? null;
    } else {
      motivo = texto(entrada.motivo)?.trim().slice(0, MAX_MOTIVO) ?? null;
      if (!motivo) throw new ErroDaRoleta("motivo_obrigatorio");
      tipo = "manual";
      destino = pessoaDasFilas(config, entrada.corretor_id);
    }
    if (!destino) throw new ErroDaRoleta("corretor_invalido");

    await client.query(`select public.fn_lead_anotar_campos($1, $2, $3::jsonb)`, [
      org,
      lead.id,
      JSON.stringify({
        [CAMPO_CORRETOR_NOME]: destino.nome,
        [CAMPO_CORRETOR_CV_ID]: destino.cv_corretor_id,
        [CAMPO_CORRETOR_FILA]: fila.nome,
      }),
    ]);

    const reason = [
      `Roleta (${fila.nome}): corretor ${destino.nome} (${ROTULO_DO_TIPO[tipo]}${pulado ? ` ${pulado.nome}` : ""})`,
      motivo ? `Motivo: ${motivo}` : null,
    ]
      .filter(Boolean)
      .join(". ");
    const linha = buildLeadActivityRow({
      organizationId: org,
      leadId: lead.id,
      contactId: lead.contact_id,
      type: ATIVIDADE_DA_ROLETA,
      sourceModule: MODULO_DA_ROLETA,
      actor: { type: "user", id: entrada.actorUserId },
      reason,
      payload: {
        tipo,
        fila_id: fila.id,
        corretor_id: destino.id,
        corretor_nome: destino.nome,
        corretor_cv_id: destino.cv_corretor_id,
        ...(pulado ? { pulado_id: pulado.id, pulado_nome: pulado.nome } : {}),
        ...(motivo ? { motivo } : {}),
        corretor_anterior: lead.anterior,
      },
    });
    await client.query(
      `insert into public.crm_lead_activities
         (organization_id, lead_id, contact_id, type, source_module, source_id, actor_kind,
          actor_agent_id, performed_by_user_id, reason, evidence, payload, performed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        linha.organization_id,
        linha.lead_id,
        linha.contact_id,
        linha.type,
        linha.source_module,
        linha.source_id,
        linha.actor_kind,
        linha.actor_agent_id,
        linha.performed_by_user_id,
        linha.reason,
        linha.evidence,
        linha.payload,
        entrada.agora.toISOString(),
      ],
    );

    return {
      tipo,
      lead_id: lead.id,
      fila_id: fila.id,
      corretor_id: destino.id,
      corretor: destino.nome,
      pulado_id: pulado?.id ?? null,
      corretor_anterior: lead.anterior,
    };
  });
  // Depois do commit: o painel não pode seguir mostrando o que valia antes.
  invalidarCacheDoPainel(org);
  return gravado;
}

/** "Zerar ciclo": só move o marco de início da fila. Nada é apagado. */
export async function zerarCicloDaFila(
  pool: pg.Pool,
  organizationId: string,
  filaId: string,
  agora: Date,
): Promise<FilaDaRoleta> {
  const gravado = await emTransacao(pool, async (client) => {
    const config = await configTravada(client, organizationId);
    const fila = config?.filas.find((f) => f.id === filaId);
    if (!config || !fila) throw new ErroDaRoleta("fila_inexistente");
    const nova = { ...fila, ciclo_desde: agora.toISOString() };
    await gravarConfigTravada(client, organizationId, {
      ...config,
      filas: config.filas.map((f) => (f.id === filaId ? nova : f)),
    });
    return nova;
  });
  // Depois do commit: o painel não pode seguir mostrando o que valia antes.
  invalidarCacheDoPainel(organizationId);
  return gravado;
}

// ─── O estado para a tela ───────────────────────────────────────────────────

export interface MembroNoEstado {
  id: string;
  nome: string;
  ordem: number;
  peso: number;
  ativo: boolean;
  ausente: boolean;
  ausente_ate: string | null;
  placar: number;
  no_ciclo: number;
  no_mes: number;
  manuais_no_mes: number;
}

export interface FilaNoEstado {
  id: string;
  nome: string;
  ciclo_desde: string | null;
  proximo_id: string | null;
  membros: MembroNoEstado[];
}

export interface LinhaDoHistorico {
  em: string;
  lead_id: string;
  fila: string;
  tipo: TipoDaRoleta;
  corretor: string;
  pulado: string | null;
  motivo: string | null;
  por: string | null;
}

export interface EstadoDaRoleta {
  filas: FilaNoEstado[];
  historico: LinhaDoHistorico[];
}

const LIMITE_DO_HISTORICO = 100;

export async function estadoDaRoleta(
  db: Db,
  organizationId: string,
  config: ConfigDoPainel,
  agora: Date,
  fuso: string,
): Promise<EstadoDaRoleta> {
  const linhas = await db.query<LinhaDoLog>(
    `select to_char(performed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as em,
            lead_id::text as lead_id, performed_by_user_id::text as por, payload
       from public.crm_lead_activities
      where organization_id = $1 and type = $3 and source_module = $2
      order by performed_at`,
    [organizationId, MODULO_DA_ROLETA, ATIVIDADE_DA_ROLETA],
  );
  const eventos = linhas
    .map((l) => ({ linha: l, evento: eventoDaLinha(l) }))
    .filter((x): x is { linha: LinhaDoLog; evento: EventoDaRoleta & { fila_id: string } } => x.evento !== null);

  // Nome de quem CLICOU (usuário do Manhattan). O nome do corretor vem da
  // configuração, com o nome gravado na linha como reserva (pessoa removida).
  const usuarios = [...new Set(eventos.map((e) => e.linha.por).filter((p): p is string => !!p))];
  const nomesDeUsuario = new Map<string, string>();
  if (usuarios.length) {
    const rows = await db.query<{ user_id: string; nome: string | null }>(
      `select user_id::text as user_id, coalesce(nullif(trim(full_name), ''), email) as nome
         from public.fn_nomes_dos_membros($1, $2::uuid[])`,
      [organizationId, usuarios],
    );
    for (const r of rows) if (r.nome) nomesDeUsuario.set(r.user_id, r.nome);
  }
  const pessoas = new Map<string, string>();
  for (const f of config.filas) for (const m of f.membros) pessoas.set(m.id, m.nome);
  const nomeDaPessoa = (id: string, reserva: unknown) => pessoas.get(id) ?? texto(reserva) ?? "—";

  const inicioDoMes = inicioDoDia(`${dataNoFuso(agora, fuso).slice(0, 7)}-01`, fuso).getTime();
  const noMes = (iso: string) => new Date(iso).getTime() >= inicioDoMes;

  const filas: FilaNoEstado[] = config.filas.map((fila) => {
    const daFila = eventos.filter((e) => e.evento.fila_id === fila.id).map((e) => e.evento);
    const placar = placarDaFila(fila, daFila, agora);
    const proximo = proximoDaFila(placar);
    return {
      id: fila.id,
      nome: fila.nome,
      ciclo_desde: fila.ciclo_desde,
      proximo_id: proximo?.id ?? null,
      membros: [...fila.membros]
        .sort((a, b) => a.ordem - b.ordem)
        .map((m) => {
          const p = placar.find((x) => x.id === m.id);
          const doMembro = daFila.filter((e) => e.corretor_id === m.id && noMes(e.em));
          return {
            id: m.id,
            nome: m.nome,
            ordem: m.ordem,
            peso: p?.peso ?? 1,
            ativo: m.ativo,
            ausente: p?.ausente ?? false,
            ausente_ate: m.ausente_ate,
            placar: p?.placar ?? 0,
            no_ciclo: p?.recebidos_no_ciclo ?? 0,
            no_mes: doMembro.filter((e) => contaNaRoleta(e.tipo)).length,
            manuais_no_mes: doMembro.filter((e) => e.tipo === "manual").length,
          };
        }),
    };
  });

  const nomeDaFila = new Map(config.filas.map((f) => [f.id, f.nome]));
  const historico = eventos
    .slice(-LIMITE_DO_HISTORICO)
    .reverse()
    .map(({ linha, evento }) => {
      const pulado = texto(linha.payload.pulado_id);
      return {
        em: evento.em,
        lead_id: linha.lead_id,
        fila: nomeDaFila.get(evento.fila_id) ?? evento.fila_id,
        tipo: evento.tipo,
        corretor: nomeDaPessoa(evento.corretor_id, linha.payload.corretor_nome),
        pulado: pulado ? nomeDaPessoa(pulado, linha.payload.pulado_nome) : null,
        motivo: texto(linha.payload.motivo),
        por: linha.por ? (nomesDeUsuario.get(linha.por) ?? null) : null,
      };
    });

  return { filas, historico };
}

/** Para o botão do card e a aba: a fila que atende o lead, ou `null`. */
export async function filaDoLeadNoBanco(
  db: Db,
  organizationId: string,
  leadId: string,
  config: ConfigDoPainel,
): Promise<{ fila_id: string; fila: string; corretor_atual: string | null } | null> {
  const lead = await db.queryOne<{ pipeline_id: string | null; tags: string[] | null; corretor: string | null }>(
    `select pipeline_id::text as pipeline_id, tags, custom_fields->>$3 as corretor from public.crm_leads
      where organization_id = $1 and id = $2 limit 1`,
    [organizationId, leadId, CAMPO_CORRETOR_NOME],
  );
  if (!lead) return null;
  const fila = filaDoLead(lead, config.filas);
  return fila ? { fila_id: fila.id, fila: fila.nome, corretor_atual: lead.corretor } : null;
}
