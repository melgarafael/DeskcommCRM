/**
 * LEITURA COMERCIAL EXPLICÁVEL — a menor saída do Supervisor Comercial (#4088).
 *
 * O que esta fatia faz: para cada negócio ABERTO, mostra um indicador
 * (`risco`, `oportunidade`, `acompanhar` ou `insuficiente`) e os motivos com o
 * dado de origem. Ela NÃO cria um segundo motor de análise:
 *
 *   • a nota é `calculaScore` (`lib/leads/score-formula.ts`), com os mesmos
 *     sinais que `recalculaScoreDoLead` usaria — só que sem gravar nada;
 *   • o risco é `classifyRisk` (`lib/leads/risk-radar.ts`), o classificador
 *     único que o radar, o card e o score já usam;
 *   • os dados vêm das tabelas existentes (`crm_leads`, `crm_stages`,
 *     `lead_state`, `lead_checkpoints`, `crm_lead_scores`, `cron_jobs`,
 *     `followup_enrollments`, `calendar_appointments`).
 *
 * O indicador é uma LEITURA, não uma nova pontuação: ele apenas dá nome ao que
 * os dois classificadores existentes já disseram. `null` continua sendo
 * "informação insuficiente" (nunca zero), e a falta aparece em `faltas`.
 *
 * NADA AQUI ESCREVE, ENVIA OU AGENDA MENSAGEM. A função é somente leitura por
 * construção: o SQL só tem SELECT e não existe importe de canal/envio.
 */
import type { Db } from "@/lib/db";
import type { ProtecaoAgenda, CompromissoProtetor } from "@/lib/agenda/protecao-followup";
import { protecaoDaAgenda } from "@/lib/agenda/protecao-followup";
import { STATUS_QUE_MORREM } from "@/lib/followup/saida-da-etapa";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import type { ScoreBand } from "@/lib/kanban/score-band";
import {
  classifyRisk,
  resolveStageWindow,
  type RiskBucket,
} from "@/lib/leads/risk-radar";
import {
  calculaScore,
  FORMULA_V,
  type FatorDoScore,
  type ScoreCalculado,
} from "@/lib/leads/score-formula";

export type IndicadorComercial = "risco" | "oportunidade" | "acompanhar" | "insuficiente";

/** O campo do banco que sustentou o motivo. Sem isto o motivo é só adjetivo. */
export interface OrigemDoDado {
  tabela: string;
  campo: string;
  registro_id: string | null;
}

export type TipoDeMotivo =
  | "pontuacao"
  | "risco"
  | "retorno"
  | "agenda"
  | "proximo_passo";

export interface MotivoDaLeitura {
  tipo: TipoDeMotivo;
  frase: string;
  /** Pontos quando veio da fórmula; `null` em motivo de risco/retorno/agenda. */
  pontos: number | null;
  origem: OrigemDoDado;
  /** Lastro clicável, quando existe (checkpoint ou mensagem). */
  ancora?: { kind: "checkpoint" | "message"; id: string };
}

export type SemSinalDaLeitura =
  | NonNullable<ScoreCalculado["semSinal"]>
  | "agenda_indisponivel";

export interface FaltaDaLeitura {
  codigo: SemSinalDaLeitura;
  frase: string;
  origem: OrigemDoDado;
}

export interface NotaDaLeitura {
  /** `null` = insuficiente. NUNCA zero. */
  valor: number | null;
  faixa: ScoreBand | null;
  motivo: string;
  sem_sinal: SemSinalDaLeitura | null;
  formula_v: number | null;
  avaliado_em: string | null;
}

export interface LeituraComercial {
  lead_id: string;
  titulo: string;
  contato_id: string | null;
  conversa_id: string | null;
  indicador: IndicadorComercial;
  risco: RiskBucket;
  horas_sem_atividade: number;
  janela: { fria_horas: number; critica_horas: number };
  score: NotaDaLeitura;
  retorno_agendado_em: string | null;
  proximo_passo: string | null;
  motivos: MotivoDaLeitura[];
  faltas: FaltaDaLeitura[];
  /** Explícito no payload: esta leitura não tem caminho de envio. */
  modo: "somente_leitura";
}

export interface EntradaDaLeitura {
  lead: {
    id: string;
    title: string | null;
    contact_id: string | null;
    conversation_id: string | null;
    status: "open" | "won" | "lost";
    last_activity_at: string | null;
    created_at: string;
  };
  estagio: { id: string; expected_duration_hours: number | null } | null;
  checkpoint: { id: string; commitments: string[]; objections: string[] } | null;
  qualificacao: Record<string, unknown> | null;
  bandAnterior: ScoreBand | null;
  retorno: {
    em: string;
    tabela: "cron_jobs" | "followup_enrollments";
    campo: "next_run_at" | "next_eval_at";
    registro_id: string | null;
  } | null;
  agenda: ProtecaoAgenda | null | undefined;
  proximoPasso: string | null;
  idioma: Idioma;
  agora: Date;
}

function limpaLista(valor: unknown): string[] {
  return Array.isArray(valor)
    ? valor.filter((item): item is string => typeof item === "string")
    : [];
}

function qualificacaoValida(valor: unknown): Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : {};
}

function campoDaRecencia(entrada: EntradaDaLeitura): "last_activity_at" | "created_at" {
  return entrada.lead.last_activity_at === null ? "created_at" : "last_activity_at";
}

function origemDoFator(fator: FatorDoScore, entrada: EntradaDaLeitura): OrigemDoDado {
  const { origem } = fator;
  if (origem.tabela === "lead_checkpoints") {
    return {
      tabela: origem.tabela,
      campo: origem.campo,
      registro_id: origem.registro_id ?? entrada.checkpoint?.id ?? null,
    };
  }
  if (origem.tabela === "lead_state") {
    return {
      tabela: origem.tabela,
      campo: origem.campo,
      // `lead_state` é por contato, não por negócio.
      registro_id: entrada.lead.contact_id,
    };
  }
  return {
    tabela: origem.tabela,
    campo: origem.campo === "last_activity_at" ? campoDaRecencia(entrada) : origem.campo,
    registro_id: entrada.lead.id,
  };
}

const FRASE_DO_RISCO: Record<"critico" | "em_risco", string> = {
  critico: "sem resposta há muito tempo",
  em_risco: "sem resposta além do esperado",
};

const FRASE_DA_FALTA: Record<SemSinalDaLeitura, string> = {
  sem_conteudo:
    "Falta conteúdo da conversa para calcular a nota (compromisso, objeção ou qualificação).",
  sem_lastro_citavel: "Falta um checkpoint que sustente a nota.",
  negocio_fechado: "Negócio encerrado não tem probabilidade de fechar.",
  agenda_indisponivel: "Não foi possível ler a agenda para classificar o risco.",
};

function origemDaFalta(
  codigo: SemSinalDaLeitura,
  entrada: EntradaDaLeitura,
): OrigemDoDado {
  switch (codigo) {
    case "sem_conteudo":
      return {
        tabela: "lead_checkpoints",
        campo: "commitments,objections",
        registro_id: entrada.checkpoint?.id ?? null,
      };
    case "sem_lastro_citavel":
      return {
        tabela: "lead_checkpoints",
        campo: "id",
        registro_id: entrada.checkpoint?.id ?? null,
      };
    case "negocio_fechado":
      return { tabela: "crm_leads", campo: "status", registro_id: entrada.lead.id };
    case "agenda_indisponivel":
      return { tabela: "calendar_appointments", campo: "status", registro_id: null };
  }
}

function escolheIndicador(
  risco: RiskBucket,
  score: ScoreCalculado,
  temRetorno: boolean,
): IndicadorComercial {
  if (risco === "critico" || risco === "em_risco") return "risco";
  if (score.score !== null && score.band === "quente") return "oportunidade";
  if (score.score === null && risco === "em_dia" && !temRetorno) return "insuficiente";
  return "acompanhar";
}

/**
 * Monta a leitura de UM negócio a partir de dados já carregados.
 *
 * Função pura (o `agora` entra por parâmetro) para o teste usar relógio fixo.
 */
export function montarLeituraComercial(entrada: EntradaDaLeitura): LeituraComercial {
  const { lead, estagio, checkpoint, idioma } = entrada;
  const qualificacao = qualificacaoValida(entrada.qualificacao);
  const referencia = lead.last_activity_at ?? lead.created_at;
  const janela = resolveStageWindow(estagio);
  const agenda = entrada.agenda ?? undefined;
  const temRetorno = entrada.retorno !== null;

  // Risco do RADAR: retorno agendado e compromisso futuro contam como "em voo".
  const risco = classifyRisk({
    agenda,
    lastActivityAt: new Date(referencia),
    now: entrada.agora,
    inFlight: temRetorno,
    window: janela,
  });

  // A NOTA replica a entrada do escritor (`recalculaScoreDoLead`): ele passa
  // `inFlight:false` e respeita a proteção de agenda. Usar o bucket do radar
  // aqui faria a leitura divergir do número que o card persiste.
  const riscoDaNota = classifyRisk({
    agenda,
    lastActivityAt: new Date(referencia),
    now: entrada.agora,
    inFlight: false,
    window: janela,
  }).bucket;

  const notaBloqueada = agenda?.motivo === "leitura_indisponivel";
  const calculado: ScoreCalculado = notaBloqueada
    ? {
        score: null,
        reason: "",
        evidence: {},
        band: null,
        semSinal: "sem_conteudo",
      }
    : calculaScore(
        {
          commitments: limpaLista(checkpoint?.commitments),
          objections: limpaLista(checkpoint?.objections),
          checkpointId: checkpoint?.id ?? null,
          qualification: qualificacao,
          risco: riscoDaNota,
          status: lead.status,
          bandAnterior: entrada.bandAnterior,
        },
        idioma,
      );

  const codigoDaFalta: SemSinalDaLeitura | null = notaBloqueada
    ? "agenda_indisponivel"
    : calculado.score === null
      ? (calculado.semSinal ?? "sem_conteudo")
      : null;

  const nota: NotaDaLeitura = {
    valor: notaBloqueada ? null : calculado.score,
    faixa: notaBloqueada ? null : calculado.band,
    motivo: notaBloqueada ? "" : calculado.reason,
    sem_sinal: codigoDaFalta,
    formula_v: notaBloqueada ? null : (calculado.evidence.formula_v ?? FORMULA_V),
    avaliado_em: entrada.agora.toISOString(),
  };

  const faltas: FaltaDaLeitura[] = codigoDaFalta
    ? [
        {
          codigo: codigoDaFalta,
          frase: traduzir(FRASE_DA_FALTA[codigoDaFalta], idioma),
          origem: origemDaFalta(codigoDaFalta, entrada),
        },
      ]
    : [];

  const motivos: MotivoDaLeitura[] = [];

  if (risco.onRadar) {
    if (risco.bucket === "critico" || risco.bucket === "em_risco") {
      motivos.push({
        tipo: "risco",
        frase: traduzir(FRASE_DO_RISCO[risco.bucket], idioma),
        pontos: null,
        origem: {
          tabela: "crm_leads",
          campo: campoDaRecencia(entrada),
          registro_id: lead.id,
        },
      });
      if (estagio?.expected_duration_hours != null) {
        motivos.push({
          tipo: "risco",
          frase:
            `${traduzir("janela do estágio", idioma)}: ` +
            `${janela.coldHours}h / ${janela.criticalHours}h`,
          pontos: null,
          origem: {
            tabela: "crm_stages",
            campo: "expected_duration_hours",
            registro_id: estagio.id,
          },
        });
      }
    }
    if (agenda?.adiar && agenda.appointment_id) {
      motivos.push({
        tipo: "agenda",
        frase: traduzir("Compromisso futuro na agenda protege o negócio", idioma),
        pontos: null,
        origem: {
          tabela: "calendar_appointments",
          campo: "status",
          registro_id: agenda.appointment_id,
        },
      });
    }
    if (entrada.retorno) {
      motivos.push({
        tipo: "retorno",
        frase: traduzir("Retorno agendado", idioma),
        pontos: null,
        origem: {
          tabela: entrada.retorno.tabela,
          campo: entrada.retorno.campo,
          registro_id: entrada.retorno.registro_id,
        },
      });
    }
  }

  if (!notaBloqueada) {
    for (const fator of calculado.evidence.factors ?? []) {
      motivos.push({
        tipo: "pontuacao",
        frase: fator.frase,
        pontos: fator.pontos,
        origem: origemDoFator(fator, entrada),
        ...(fator.ancora ? { ancora: fator.ancora } : {}),
      });
    }
  }

  const proximoPasso = entrada.proximoPasso?.trim() || null;
  if (proximoPasso) {
    motivos.push({
      tipo: "proximo_passo",
      frase: traduzir("Próxima ação: {texto}", idioma).replace("{texto}", proximoPasso),
      pontos: null,
      origem: {
        tabela: "lead_state",
        campo: "next_action",
        registro_id: lead.contact_id,
      },
    });
  }

  return {
    lead_id: lead.id,
    titulo: lead.title ?? "",
    contato_id: lead.contact_id,
    conversa_id: lead.conversation_id,
    indicador: escolheIndicador(risco.bucket, calculado, temRetorno),
    risco: risco.bucket,
    horas_sem_atividade: Math.round(risco.hoursSinceActivity * 10) / 10,
    janela: { fria_horas: janela.coldHours, critica_horas: janela.criticalHours },
    score: nota,
    retorno_agendado_em: entrada.retorno?.em ?? null,
    proximo_passo: proximoPasso,
    motivos,
    faltas,
    modo: "somente_leitura",
  };
}

interface LinhaDoLead {
  id: string;
  title: string | null;
  contact_id: string | null;
  stage_id: string | null;
  status: "open" | "won" | "lost";
  last_activity_at: string | null;
  created_at: string;
  estagio_id: string | null;
  expected_duration_hours: number | null;
  checkpoint_id: string | null;
  commitments: unknown;
  objections: unknown;
  qualification: unknown;
  next_action: string | null;
  band_anterior: ScoreBand | null;
  retorno_em: string | null;
  retorno_tabela: "cron_jobs" | "followup_enrollments" | null;
  retorno_campo: "next_run_at" | "next_eval_at" | null;
  retorno_registro_id: string | null;
  conversa_id: string | null;
}

const SQL_DOS_LEADS = `
  with retornos as (
    select cj.contact_id, cj.next_run_at as em,
           'cron_jobs'::text as tabela, 'next_run_at'::text as campo,
           cj.id as registro_id
      from cron_jobs cj
     where cj.organization_id = $1
       and cj.kind = 'at'
       and cj.enabled
       and cj.next_run_at > $3
    union all
    select fe.contact_id, fe.next_eval_at as em,
           'followup_enrollments'::text as tabela, 'next_eval_at'::text as campo,
           fe.id as registro_id
      from followup_enrollments fe
     where fe.organization_id = $1
       and fe.status = any($4::text[])
       and fe.next_eval_at > $3
  ),
  -- O em desta CTE é timestamptz, e NÃO em::text as em: no Postgres o nome
  -- no ORDER BY prioritiza o alias da saída, então em::text as em fazia o
  -- DISTINCT ON ordenar pelo TEXTO da data. Em fuso com horário de verão
  -- (ex.: Europe/Lisbon no fim do DST) a ordem lexicográfica inverte a
  -- cronológica e o "primeiro retorno" escolhido era o errado. O cast para
  -- texto fica só na projeção final, onde o consumidor espera string.
  proximo_retorno as (
    select distinct on (contact_id)
           contact_id,
           em,
           tabela,
           campo,
           registro_id
      from retornos
     order by contact_id, retornos.em asc
  )
  select l.id, l.title, l.contact_id, l.stage_id, l.status,
         l.last_activity_at::text, l.created_at::text,
         s.id as estagio_id, s.expected_duration_hours,
         ck.id as checkpoint_id, ck.commitments, ck.objections,
         ls.qualification, ls.next_action,
         sc.ai_probability_band as band_anterior,
         pr.em::text as retorno_em, pr.tabela as retorno_tabela,
         pr.campo as retorno_campo, pr.registro_id as retorno_registro_id,
         cv.id as conversa_id
    from crm_leads l
    left join crm_stages s
           on s.id = l.stage_id and s.organization_id = l.organization_id
    left join lead_state ls
           on ls.contact_id = l.contact_id and ls.organization_id = l.organization_id
    left join lateral (
      select c.id, c.commitments, c.objections
        from lead_checkpoints c
       where c.contact_id = l.contact_id and c.organization_id = l.organization_id
       order by c.seq desc
       limit 1
    ) ck on true
    left join crm_lead_scores sc
           on sc.lead_id = l.id and sc.organization_id = l.organization_id
    left join proximo_retorno pr on pr.contact_id = l.contact_id
    left join lateral (
      select c.id
        from conversations c
       where c.contact_id = l.contact_id and c.organization_id = l.organization_id
       order by c.created_at desc, c.id desc
       limit 1
    ) cv on true
   where l.organization_id = $1
     and l.status = 'open'
     and l.nao_comercial_em is null
     and not exists (
       select 1 from contacts k
        where k.id = l.contact_id
          and k.organization_id = l.organization_id
          and k.is_personal
     )
     and ($5::uuid is null or l.id = $5::uuid)
     and not exists (
       select 1 from crm_pipelines p
        where p.id = l.pipeline_id
          and p.organization_id = l.organization_id
          and p.is_archived
     )
   order by l.last_activity_at asc nulls first, l.id
   limit $2
`;

function agendaIndisponivel(agora: Date): ProtecaoAgenda {
  return {
    adiar: true,
    motivo: "leitura_indisponivel",
    appointment_id: null,
    reavaliar_em: new Date(agora.getTime() + 60_000).toISOString(),
  };
}

async function carregaAgendaPorContato(
  db: Db,
  organizationId: string,
  contatos: string[],
  configuracoesDaOrg: { agenda?: unknown } | null | undefined,
  agora: Date,
): Promise<Map<string, ProtecaoAgenda>> {
  const mapa = new Map<string, ProtecaoAgenda>();
  const bloqueada = agendaIndisponivel(agora);
  if (contatos.length === 0) return mapa;
  if (configuracoesDaOrg == null) {
    for (const conta of contatos) mapa.set(conta, bloqueada);
    return mapa;
  }

  let compromissos: CompromissoProtetor[];
  try {
    compromissos = await db.query<CompromissoProtetor>(
      `select id, contact_id, revision::float8, starts_at::text, ends_at::text, status
         from calendar_appointments
        where organization_id = $1
          and contact_id = any($2::uuid[])
          and status in ('pending', 'confirmed')`,
      [organizationId, contatos],
    );
  } catch {
    for (const conta of contatos) mapa.set(conta, bloqueada);
    return mapa;
  }

  const porContato = new Map<string, CompromissoProtetor[]>();
  for (const compromisso of compromissos) {
    if (!compromisso.contact_id) continue;
    const lista = porContato.get(compromisso.contact_id) ?? [];
    lista.push(compromisso);
    porContato.set(compromisso.contact_id, lista);
  }
  for (const conta of contatos) {
    try {
      mapa.set(
        conta,
        protecaoDaAgenda(porContato.get(conta) ?? [], configuracoesDaOrg?.agenda, agora),
      );
    } catch {
      mapa.set(conta, bloqueada);
    }
  }
  return mapa;
}

const PESO_DO_INDICADOR: Record<IndicadorComercial, number> = {
  risco: 0,
  oportunidade: 1,
  acompanhar: 2,
  insuficiente: 3,
};

export interface OpcoesDaLeitura {
  organizationId: string;
  /** 1..200; o teto existe para a leitura não varrer a base inteira. */
  limite?: number;
  /**
   * Só este negócio (o dossiê). Vai DENTRO do SQL, antes do `limit`: procurar
   * o negócio na lista já cortada perde quem tem atividade recente.
   */
  leadId?: string | null;
  agora?: Date;
  idioma?: Idioma | null;
}

/**
 * Carrega os negócios abertos da organização e devolve a leitura explicável.
 *
 * Tudo é SELECT. A organização vem de `requireRole` na rota, nunca de query
 * string; o SQL aplica o mesmo escopo de inquilino em todas as tabelas.
 */
export async function carregaLeiturasComerciais(
  db: Db,
  opcoes: OpcoesDaLeitura,
): Promise<LeituraComercial[]> {
  const agora = opcoes.agora ?? new Date();
  const limite = Math.max(1, Math.min(200, Math.trunc(opcoes.limite ?? 50)));

  const organizacao = await db
    .queryOne<{ settings: { agenda?: unknown } | null; locale: string | null }>(
      "select settings, locale from organizations where id = $1",
      [opcoes.organizationId],
    )
    .catch(() => null);
  const idioma = normalizarIdioma(organizacao?.locale ?? opcoes.idioma ?? null);

  const linhas = await db.query<LinhaDoLead>(SQL_DOS_LEADS, [
    opcoes.organizationId,
    limite,
    agora.toISOString(),
    [...STATUS_QUE_MORREM],
    opcoes.leadId ?? null,
  ]);
  if (linhas.length === 0) return [];

  const contatos = [
    ...new Set(
      linhas.map((linha) => linha.contact_id).filter((id): id is string => id !== null),
    ),
  ];
  const agendaPorContato = await carregaAgendaPorContato(
    db,
    opcoes.organizationId,
    contatos,
    organizacao?.settings,
    agora,
  );

  const leituras = linhas.map((linha) =>
    montarLeituraComercial({
      lead: {
        id: linha.id,
        title: linha.title,
        contact_id: linha.contact_id,
        conversation_id: linha.conversa_id,
        status: linha.status,
        last_activity_at: linha.last_activity_at,
        created_at: linha.created_at,
      },
      estagio: linha.estagio_id
        ? {
            id: linha.estagio_id,
            expected_duration_hours: linha.expected_duration_hours,
          }
        : null,
      checkpoint: linha.checkpoint_id
        ? {
            id: linha.checkpoint_id,
            commitments: limpaLista(linha.commitments),
            objections: limpaLista(linha.objections),
          }
        : null,
      qualificacao: qualificacaoValida(linha.qualification),
      bandAnterior: linha.band_anterior,
      retorno:
        linha.retorno_em && linha.retorno_tabela && linha.retorno_campo
          ? {
              em: linha.retorno_em,
              tabela: linha.retorno_tabela,
              campo: linha.retorno_campo,
              registro_id: linha.retorno_registro_id,
            }
          : null,
      agenda: linha.contact_id ? agendaPorContato.get(linha.contact_id) : undefined,
      proximoPasso: linha.next_action,
      idioma,
      agora,
    }),
  );

  return leituras.sort(
    (a, b) =>
      PESO_DO_INDICADOR[a.indicador] - PESO_DO_INDICADOR[b.indicador] ||
      b.horas_sem_atividade - a.horas_sem_atividade ||
      a.lead_id.localeCompare(b.lead_id),
  );
}
