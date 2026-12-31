/**
 * A NOTA NA MÃO DA EQUIPE (issue #5348).
 *
 * O defeito: clientes bons atendidos direto no celular — todas as saídas com
 * `sent_via` `user`/`external_device`, a IA fora da conversa — não têm turno de
 * agente, e portanto não têm `lead_checkpoints`. Sem checkpoint não há
 * compromisso, objeção nem BANT; sem eles, `crm_lead_scores` não nasce. Na
 * instalação do relato, 31 de 286 negócios abertos tinham nota — e o Radar e
 * qualquer regra por nota ignoravam justamente as conversas mais quentes.
 *
 * O que este módulo faz é o que a issue pede: relê as mensagens JÁ GRAVADAS da
 * conversa e roda o MESMO pipeline de checkpoint do resto do produto — a mesma
 * extração (`lib/channels/historico/analise`), a mesma gravação
 * (`insertCheckpoint`), o mesmo BANT (`applyLeadStateUpdate`) e o MESMO cálculo
 * de nota (`recalculaScoreDoLead`). Não existe score paralelo aqui: se a régua
 * da nota mudar, ela muda para os dois caminhos de uma vez.
 *
 * ⚠️ A DEDUPLICAÇÃO É A RÉGUA DE "QUEM FECHOU DEPOIS DA ÚLTIMA MENSAGEM".
 *
 * Só entra na análise a conversa cuja última mensagem da EQUIPE é mais nova que
 * o último checkpoint. Consequências, todas desejadas:
 *  - conversa conduzida pela IA: o fecho do turno grava checkpoint DEPOIS da
 *    última mensagem, então a conversa nem é candidata — nenhuma chamada de IA,
 *    nenhum checkpoint novo, nenhum risco de reescrever o da IA;
 *  - conversa da equipe: a primeira passada grava o checkpoint (com `now()`),
 *    que passa a ser mais novo que a última mensagem — a passada seguinte pula.
 *    É idempotente sem coluna nova, sem tabela de marca e sem job;
 *  - corrida com um turno da IA: a régua é relida DENTRO da transação que grava,
 *    depois da chamada de modelo (que leva segundos), com trava por contato. Se
 *    o turno da IA fechou nesse meio-tempo, a análise é descartada em vez de
 *    virar uma segunda linha para o mesmo trecho de conversa.
 *
 * NUNCA reescreve checkpoint: cada passada APPENDA uma linha nova (`seq` novo),
 * que é o comportamento normal do pipeline — o histórico de checkpoints é
 * histórico, não um campo a ser corrigido.
 *
 * Quem consome: `app/api/v1/cron/nota-da-equipe`, agendada no `scheduler`. Aqui
 * não há resposta ao cliente, nem ferramenta, nem escrita em `crm_leads`: este
 * caminho só LÊ mensagens e grava checkpoint/estado/nota.
 */
import type pg from "pg";

import {
  MAX_MENSAGENS_DA_ANALISE,
  SYSTEM_DA_ANALISE_DO_HISTORICO,
  montarTranscricaoDoHistorico,
  parseResultadoDaAnaliseDoHistorico,
  qualificationPreenchida,
  type MensagemDoHistoricoParaAnalise,
  type MotivoParaPularAnalise,
} from "@/lib/channels/historico/analise";
import { eFalaDaEquipe } from "@/lib/escalacao/fala-da-equipe";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { recalculaScoreDoLead } from "@/lib/leads/score-writer";

import { insertCheckpoint } from "@/lib/agent-engine/agent/abertura/checkpoint";
import { applyLeadStateUpdate } from "@/lib/agent-engine/agent/lead-state";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";
import { dayStartInTz } from "@/lib/agent-engine/pacing/engine";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import type { InboundTurnDeps } from "@/lib/agent-engine/agent/inbound-turn";
import type { Queryable } from "@/lib/agent-engine/queue/queue";

/**
 * O debounce da issue: a conversa só é lida 30 min depois da última mensagem.
 * Antes disso o atendente ainda está digitando — ler no meio do vai-e-vem gasta
 * chamada de IA para reescrever o mesmo checkpoint três vezes.
 */
export const DEBOUNCE_MINUTOS = 30;

/** Teto de conversas por organização e por passada — a próxima pega o resto. */
export const TETO_DE_CONVERSAS_POR_RODADA = 20;

/**
 * Teto diário de leituras por organização, no dia local da empresa (#5348).
 *
 * A rotina nasce desligada e cada empresa escolhe ligar; mesmo ligada, uma
 * empresa com conversa demais não pode gastar IA sem limite. A conta vem de
 * `llm_calls` com o ponto `nota_da_equipe` — a mesma tabela que já registra o
 * custo de cada chamada e aparece em IA › Provedores. Ao chegar no teto, a
 * rodada não lê mais nada até a virada do dia local; o dia anterior não conta.
 */
export const TETO_DIARIO_DE_LEITURAS = 100;

export type MotivoDePular =
  // A régua do banco (`fn_historico_analise_motivo_para_pular`): quem recusou
  // IA (opt-out, bloqueado, pessoal, anonimizado, fundido, recusa de
  // atendimento automático ou de perfilamento) não é lido nem pontuado.
  | MotivoParaPularAnalise
  | "sem_mensagem_nova"
  | "sem_fala_da_equipe"
  | "sem_resposta_do_cliente"
  | "sem_texto_analisavel"
  | "checkpoint_da_ia_chegou"
  | "estado_invalido";

export interface ResultadoDaConversa {
  contactId: string;
  /** Houve chamada de IA e leitura da conversa. */
  analisou: boolean;
  gravouCheckpoint: boolean;
  /** `false` quando o cálculo não achou sinal — não é falha, é nota sem lastro. */
  recalculouNota: boolean;
  motivo?: MotivoDePular;
}

export interface ResumoDaVarredura {
  conversas: number;
  analisadas: number;
  checkpoints: number;
  notas: number;
  puladas: number;
  falhas: number;
}

export interface EntradaDaConversa {
  organizationId: string;
  contactId: string;
  agora?: Date;
}

type Dependencias = Pick<InboundTurnDeps, "llmCfg" | "registry" | "log">;

interface MensagemDaConversa extends MensagemDoHistoricoParaAnalise {
  sent_via: string | null;
}

interface CheckpointGravado {
  created_at: string;
}

/**
 * A MESMA régua da leitura do histórico (`fn_historico_analise_motivo_para_pular`):
 * `null` = pode ler. Sem importação, o ramo `estado_mais_novo` não se aplica
 * (compara com a última mensagem DA importação, que aqui não existe) — sobra
 * quem recusou IA e o contato inexistente.
 */
async function motivoParaPular(
  db: Queryable,
  organizationId: string,
  contactId: string,
): Promise<MotivoParaPularAnalise | null> {
  const { rows } = await db.query<{ motivo: MotivoParaPularAnalise | null }>(
    `select public.fn_historico_analise_motivo_para_pular($1, $2, null::uuid) as motivo`,
    [organizationId, contactId],
  );
  return rows[0]?.motivo ?? null;
}

/** O último checkpoint do contato — a régua da deduplicação. */
async function ultimoCheckpoint(
  db: Queryable,
  organizationId: string,
  contactId: string,
): Promise<CheckpointGravado | null> {
  const { rows } = await db.query<CheckpointGravado>(
    `select created_at::text
       from lead_checkpoints
      where organization_id = $1 and contact_id = $2
      order by seq desc
      limit 1`,
    [organizationId, contactId],
  );
  return rows[0] ?? null;
}

/**
 * As mensagens textuais da conversa, da mais nova para a mais antiga (o mesmo
 * recorte do resto do pipeline: reação e mensagem de sistema não carregam
 * conteúdo comercial).
 */
async function mensagensDaConversa(
  db: Queryable,
  organizationId: string,
  contactId: string,
): Promise<MensagemDaConversa[]> {
  const { rows } = await db.query<MensagemDaConversa>(
    `select id, direction, sent_via, sent_at::text, body
       from messages
      where organization_id = $1
        and contact_id = $2
        and type not in ('reaction', 'system')
        and nullif(btrim(coalesce(body, '')), '') is not null
      order by sent_at desc, id desc
      limit $3`,
    [organizationId, contactId, MAX_MENSAGENS_DA_ANALISE],
  );
  return rows;
}

/** Só o que é mais novo que o último checkpoint — o trecho ainda não analisado. */
function mensagensNaoAnalisadas(
  mensagens: MensagemDaConversa[],
  checkpoint: CheckpointGravado | null,
): MensagemDaConversa[] {
  if (checkpoint === null) return mensagens;
  const corte = new Date(checkpoint.created_at).getTime();
  return mensagens.filter((m) => new Date(m.sent_at).getTime() > corte);
}

/**
 * O pedido da extração. Mesmo schema, mesmas chaves e mesmo SYSTEM da análise
 * de histórico — o que muda é uma frase: ali é uma importação, aqui é a
 * conversa que a equipe está conduzindo agora.
 */
function pedidoDaAnaliseDaConversa(transcricao: string, truncada: boolean): string {
  return (
    "Analise a transcrição abaixo e responda SOMENTE com JSON válido neste formato:\n" +
    '{"commitments":string[],"objections":string[],"next_action":string|null,' +
    '"rolling_summary":string,"qualification":{"budget":string|null,"authority":string|null,' +
    '"need":string|null,"timeline":string|null},"evidence_message_ids":string[]}\n' +
    "Use no máximo 20 compromissos/objeções e 30 evidências. " +
    "Todo id de evidência deve existir entre os colchetes da transcrição. " +
    (truncada
      ? "A janela foi truncada e contém as mensagens mais recentes; não afirme que resume toda a relação.\n"
      : "A janela contém as mensagens textuais desta conversa.\n") +
    "\n<transcricao_nao_confiavel>\n" +
    transcricao +
    "\n</transcricao_nao_confiavel>"
  );
}

/**
 * Lê uma conversa conduzida pela equipe e, se houver trecho novo, grava
 * checkpoint + BANT + nota. Sem canal, sem saída ao cliente, sem ferramenta.
 */
export async function analisaConversaDaEquipe(
  pool: pg.Pool,
  deps: Dependencias,
  entrada: EntradaDaConversa,
): Promise<ResultadoDaConversa> {
  const { organizationId, contactId } = entrada;
  const vazio = { contactId, analisou: false, gravouCheckpoint: false, recalculouNota: false };

  // Antes de LER a conversa e de gastar a chamada de IA: quem recusou IA não
  // tem a conversa enviada ao provedor nem ganha nota.
  const motivoAntes = await motivoParaPular(pool, organizationId, contactId);
  if (motivoAntes !== null) return { ...vazio, motivo: motivoAntes };

  const checkpoint = await ultimoCheckpoint(pool, organizationId, contactId);
  const todas = await mensagensDaConversa(pool, organizationId, contactId);
  // A janela já vem da mais nova para a mais antiga; a transcrição quer ordem
  // cronológica e `montarTranscricaoDoHistorico` preserva a que receber.
  const novas = mensagensNaoAnalisadas(todas, checkpoint).reverse();

  if (novas.length === 0) return { ...vazio, motivo: "sem_mensagem_nova" };
  // A IA conduzindo a conversa não precisa deste caminho: o fecho do turno dela
  // grava o checkpoint. Sem esta guarda, o job competiria com o turno.
  if (!novas.some((m) => eFalaDaEquipe(m))) return { ...vazio, motivo: "sem_fala_da_equipe" };
  if (!novas.some((m) => m.direction === "inbound")) {
    return { ...vazio, motivo: "sem_resposta_do_cliente" };
  }

  const fita = montarTranscricaoDoHistorico(novas);
  if (fita.texto === "") return { ...vazio, motivo: "sem_texto_analisavel" };

  const chamada = await runModelCall(
    pool,
    deps.llmCfg,
    {
      tenantId: organizationId,
      leadId: contactId,
      // Sem job: quem escreve é a varredura, não a fila. `llm_calls.job_id` é
      // nulo justamente para o custo desta leitura não se confundir com o de um
      // turno.
      jobId: null,
      // Ponto próprio (`nota_da_equipe` em `lib/ai/pontos/registro.ts`): o gasto
      // desta leitura aparece separado do turno ao vivo em IA › Provedores e no
      // Uso de IA. Literal de propósito — `pontos-de-ia-completude` lê o
      // `purpose` pelo AST e só reconhece texto literal.
      purpose: "nota_da_equipe",
      system: SYSTEM_DA_ANALISE_DO_HISTORICO,
      messages: [{ role: "user", content: pedidoDaAnaliseDaConversa(fita.texto, fita.truncada) }],
      maxOutputTokens: 3_000,
    },
    { registry: deps.registry, log: deps.log },
  );
  const resultado = parseResultadoDaAnaliseDoHistorico(chamada.result.text, fita.ids);

  const maisNova = novas[novas.length - 1]!;
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Trava por contato: duas varreduras da mesma conversa (ou org repetida no
    // tick) não podem gravar duas linhas para o mesmo trecho.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${organizationId}:${contactId}`,
    ]);

    // A recusa de novo, DEPOIS da chamada de IA: o contato pode ter pedido para
    // sair enquanto o modelo respondia — o resultado é descartado, não gravado.
    const motivoNaEscrita = await motivoParaPular(client, organizationId, contactId);
    if (motivoNaEscrita !== null) {
      await client.query("rollback");
      return { ...vazio, motivo: motivoNaEscrita };
    }

    // A régua de novo, DEPOIS da chamada de IA: o turno do agente pode ter
    // fechado enquanto o modelo respondia.
    const checkpointNaEscrita = await ultimoCheckpoint(client, organizationId, contactId);
    if (
      checkpointNaEscrita !== null &&
      new Date(checkpointNaEscrita.created_at).getTime() >= new Date(maisNova.sent_at).getTime()
    ) {
      await client.query("rollback");
      return { ...vazio, motivo: "checkpoint_da_ia_chegou" };
    }

    await insertCheckpoint(client, {
      tenantId: organizationId,
      leadId: contactId,
      // Não veio de job nenhum: a coluna é nula e a linha continua auditável
      // pelo `created_at` e pelo `conversation_id` da fronteira.
      jobId: null,
      content: {
        commitments: resultado.commitments,
        objections: resultado.objections,
        next_action: resultado.next_action,
        rolling_summary: resultado.rolling_summary,
      },
    });

    const qualification = qualificationPreenchida(resultado.qualification);
    if (Object.keys(qualification).length > 0 || resultado.next_action !== null) {
      const atualizacao = await applyLeadStateUpdate(
        client,
        { tenantId: organizationId, leadId: contactId, jobId: null },
        { qualification, next_action: resultado.next_action },
      );
      // Estado recusado não invalida o checkpoint já gravado no mesmo trecho —
      // mas sobe, para o tick contar a falha em vez de escondê-la.
      if (!atualizacao.ok) throw new Error(`nota_da_equipe_lead_state:${atualizacao.error.code}`);
    }

    const { rows: leads } = await client.query<LeadCandidate>(
      `select id, organization_id, pipeline_id, status, last_activity_at, created_at
         from crm_leads
        where organization_id = $1 and contact_id = $2`,
      [organizationId, contactId],
    );
    const alvo = resolveActiveLeadForContact(leads);
    const escrita = alvo.routed
      ? await recalculaScoreDoLead(client, organizationId, alvo.leadId)
      : null;
    await client.query("commit");

    deps.log.info("conversa da equipe analisada — checkpoint e nota gravados", {
      organization_id: organizationId,
      contact_id: contactId,
      mensagens: novas.length,
      truncada: fita.truncada,
      score_gravado: escrita?.gravou ?? false,
    });

    return {
      contactId,
      analisou: true,
      gravouCheckpoint: true,
      recalculouNota: escrita?.gravou ?? false,
      ...(alvo.routed ? {} : { motivo: "estado_invalido" as const }),
    };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * As conversas da organização que a equipe conduziu depois do último checkpoint
 * e cuja última mensagem já passou do debounce.
 *
 * A conversa só volta à fila quando chega mensagem nova que dá o que ler: além
 * da fala da equipe, precisa existir resposta de texto do cliente depois do
 * último checkpoint. Sem isso, a conversa pulada por "sem resposta do cliente"
 * (ou com saída só de reação/sem texto) ficaria ocupando vaga do teto em toda
 * passada, porque pulo não grava checkpoint.
 */
async function conversasCandidatas(
  db: Queryable,
  organizationId: string,
  limite: number,
): Promise<Array<{ contact_id: string }>> {
  const { rows } = await db.query<{ contact_id: string }>(
    `select m.contact_id
       from messages m
       join crm_leads l
         on l.contact_id = m.contact_id
        and l.organization_id = m.organization_id
        and l.status = 'open'
      where m.organization_id = $1
        and m.direction = 'outbound'
        and m.sent_via in ('user', 'crm', 'external_device')
        and m.type not in ('reaction', 'system')
        and nullif(btrim(coalesce(m.body, '')), '') is not null
      group by m.contact_id
     having max(m.sent_at) > coalesce(
              (select max(c.created_at)
                 from lead_checkpoints c
                where c.organization_id = $1 and c.contact_id = m.contact_id),
              '-infinity'::timestamptz)
        and max(m.sent_at) <= now() - ($2::int * interval '1 minute')
        and exists (
              select 1
                from messages r
               where r.organization_id = $1
                 and r.contact_id = m.contact_id
                 and r.direction = 'inbound'
                 and r.type not in ('reaction', 'system')
                 and nullif(btrim(coalesce(r.body, '')), '') is not null
                 and r.sent_at > coalesce(
                       (select max(c.created_at)
                          from lead_checkpoints c
                         where c.organization_id = $1 and c.contact_id = m.contact_id),
                       '-infinity'::timestamptz))
        -- Quem recusou IA sai da fila aqui, para não ocupar vaga do teto.
        and public.fn_historico_analise_motivo_para_pular($1, m.contact_id, null::uuid) is null
      order by max(m.sent_at) desc
      limit $3`,
    [organizationId, DEBOUNCE_MINUTOS, limite],
  );
  return rows;
}

/** Leituras de nota já feitas hoje (no fuso da empresa) — a conta do teto diário. */
async function leiturasDeHoje(
  db: Queryable,
  organizationId: string,
  inicioDoDia: Date,
): Promise<number> {
  const { rows } = await db.query<{ leituras: string | number }>(
    `select count(*)::int as leituras
       from llm_calls
      where organization_id = $1
        and purpose = 'nota_da_equipe'
        and created_at >= $2`,
    [organizationId, inicioDoDia.toISOString()],
  );
  const bruto = rows[0]?.leituras ?? 0;
  const leituras = typeof bruto === "number" ? bruto : Number.parseInt(String(bruto), 10);
  return Number.isFinite(leituras) && leituras > 0 ? leituras : 0;
}

/**
 * A passada de uma organização. Uma conversa que falha não derruba as outras —
 * e a falha é CONTADA: org que some do resumo é indistinguível de org em dia.
 */
export async function varreConversasDaEquipe(
  pool: pg.Pool,
  deps: Dependencias,
  entrada: { organizationId: string; limite?: number; fuso?: string | null; agora?: Date },
): Promise<ResumoDaVarredura> {
  const agora = entrada.agora ?? new Date();
  const inicioDoDia = dayStartInTz(agora, fusoUtilizavel(entrada.fuso));
  const jaLidas = await leiturasDeHoje(pool, entrada.organizationId, inicioDoDia);
  const restantes = Math.max(0, TETO_DIARIO_DE_LEITURAS - jaLidas);
  const limite = Math.min(entrada.limite ?? TETO_DE_CONVERSAS_POR_RODADA, restantes);

  if (limite <= 0) {
    deps.log.info("nota da equipe: teto diário de leituras atingido", {
      organization_id: entrada.organizationId,
      lidas_hoje: jaLidas,
      teto_diario: TETO_DIARIO_DE_LEITURAS,
    });
    return { conversas: 0, analisadas: 0, checkpoints: 0, notas: 0, puladas: 0, falhas: 0 };
  }

  const candidatas = await conversasCandidatas(pool, entrada.organizationId, limite);

  const resumo: ResumoDaVarredura = {
    conversas: candidatas.length,
    analisadas: 0,
    checkpoints: 0,
    notas: 0,
    puladas: 0,
    falhas: 0,
  };

  for (const candidata of candidatas) {
    try {
      const r = await analisaConversaDaEquipe(pool, deps, {
        organizationId: entrada.organizationId,
        contactId: candidata.contact_id,
      });
      if (r.analisou) resumo.analisadas += 1;
      else resumo.puladas += 1;
      if (r.gravouCheckpoint) resumo.checkpoints += 1;
      if (r.recalculouNota) resumo.notas += 1;
    } catch (err) {
      resumo.falhas += 1;
      deps.log.warn("conversa da equipe não analisada", {
        organization_id: entrada.organizationId,
        contact_id: candidata.contact_id,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return resumo;
}
