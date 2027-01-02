/**
 * CONVERSA SEM PROPÓSITO — a trava que encerra o atendimento de quem só está
 * brincando, provocando ou deixou claro que não quer nada.
 *
 * ## O que falta hoje, e por que é este arquivo
 *
 * As duas travas irmãs do #4590 cortam o abuso MECÂNICO:
 *
 *  - `teto-de-respostas.ts` conta QUANTAS respostas a IA mandou na janela;
 *  - `interlocutor-automatico.ts` reconhece o OUTRO LADO como robô.
 *
 * Nenhuma das duas enxerga a PESSOA que digita com as próprias mãos e não tem
 * intenção real de ser atendida. Para ela, cada mensagem abre um turno inteiro
 * (~1,7 centavo medido nesta instalação, somando `agent_turn`, `operator_turn`
 * e `checkpoint`) e nenhuma trava diminui o gasto.
 *
 * A detecção mora em `../guardrails/sem-proposito/classifier.ts` (classificador
 * auxiliar barato, uma chamada por mensagem nova). Aqui mora o que se FAZ com o
 * veredito — e as três peças são as mesmas das irmãs:
 *
 *  1. **A contagem por conversa** em `conversations.metadata.sem_proposito`
 *     (jsonb que já existe; sem coluna e sem migration), com JANELA de 24 h: dois
 *     vereditos altos separados por dias não são "a mesma pessoa enrolando".
 *  2. **O gate** (`semPropositoGate`) na cadeia `before_send`, que veta a
 *     resposta quando a contagem chega a `VEREDITOS_PARA_ENCERRAR`.
 *  3. **O pós-veto** (`envio/aviso-do-veto.ts`): aviso na Central e silêncio
 *     TEMPORAL da conversa em `conversations.bot_silenced_until` — a mesma
 *     coluna do botão "Devolver para a IA", com horizonte e nunca `'infinity'`.
 *
 * ## Conservador por construção
 *
 * Silenciar um cliente real é o pior desfecho possível deste módulo. Por isso:
 *
 *  - só conta veredito `high` (o `low` fica no trace e não aproxima o silêncio);
 *  - **veredito que falhou não conta** (`falhou: true`) — infraestrutura fora do
 *    ar não pode virar prova contra o cliente;
 *  - **negócio com avanço não conta** (`ESTAGIOS_COM_AVANCO`): quem já saiu de
 *    "Já respondi" provou que é cliente, e duas piadas no meio do atendimento
 *    não o transformam em troll;
 *  - **dois vereditos** em mensagens distintas e dentro de 24 h;
 *  - o silêncio é **reversível e visível**: a equipe é avisada na Central e o
 *    botão da conversa devolve o atendimento à IA em um clique.
 *
 * ## Fail-open com registro
 *
 * Toda leitura/gravação daqui **nunca lança**: falha vira `null` (leitura) ou
 * `false` (escrita) com um warn no log. Uma trava auxiliar não pode derrubar o
 * turno de um cliente que está do outro lado esperando resposta.
 */
import type pg from 'pg';

import { instanteDoBanco } from '@/lib/tempo/agora';
import { insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';
import type { Gate, GateContext, GateVerdict } from '../guardrails/before-send';

type Queryable = Pick<pg.Pool, 'query'>;

/** Código do veto — rótulo fechado: vai ao modelo, ao log e ao trace da cadeia. */
export const CODIGO_DO_SEM_PROPOSITO = 'sem_proposito';

/**
 * Quantos vereditos ALTOS, em mensagens distintas, encerram o atendimento.
 *
 * Dois: o primeiro pode ser um mal-entendido do classificador (uma piada
 * isolada de um cliente de verdade); o segundo, dentro da janela, já é padrão.
 * Baixar para 1 faria de uma piada solta um silêncio de 12 h.
 */
export const VEREDITOS_PARA_ENCERRAR = 2;

/**
 * Largura da janela da contagem, em horas.
 *
 * 24 h: a mesma tarde de zoeira conta junto; o "não quero nada" de semana
 * passada não se soma à brincadeira de hoje.
 */
export const JANELA_DOS_VEREDITOS_HORAS = 24;

/**
 * Silêncio padrão ao encerrar, em minutos (12 h).
 *
 * Limitado de propósito: pega a noite e a manhã seguinte (a janela em que a
 * zoeira continua), e quem discorda devolve a conversa à IA em um clique. O
 * teto de sanidade é o mesmo do teto de respostas (24 h) — acima disso é
 * `'infinity'` disfarçado, e `'infinity'` é reservado ao handoff humano.
 */
export const SILENCIO_DO_SEM_PROPOSITO_MINUTOS = 720;
export const SILENCIO_DO_SEM_PROPOSITO_MINUTOS_MAXIMO = 1_440;

/**
 * Estágios do funil em que o negócio já ANDOU — prova de que a pessoa é
 * cliente de verdade. Nesses, veredito nenhum conta para o silêncio.
 *
 * `new`/`contacted`/`qualifying` ficam de fora: é exatamente onde o troll para.
 */
export const ESTAGIOS_COM_AVANCO: ReadonlySet<string> = new Set([
  'qualified',
  'negotiating',
  'won',
]);

/** Motivo gravado em `conversations.last_handoff_reason` ao silenciar. */
export const MOTIVO_DO_SILENCIO_POR_SEM_PROPOSITO =
  'Conversa sem intenção real de atendimento';

/** Título FIXO: é parte da chave do dedupe (`kind_ref_e_titulo`). */
export const TITULO_DO_AVISO_DO_SEM_PROPOSITO =
  'A IA parou de responder: conversa sem intenção real de atendimento — confira se é um cliente';

/** O que fica gravado em `conversations.metadata.sem_proposito`. */
export interface EstadoSemProposito {
  /** Vereditos altos contados dentro da janela. */
  vereditos: number;
  /** Quando o último veredito foi contado (ISO 8601), ou `null` se nunca. */
  ultimo_em: string | null;
}

/** Objeto jsonb, ou `null` para qualquer outra coisa (jsonb é escrito à mão). */
function objetoJson(valor: unknown): Record<string, unknown> | null {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return null;
  return valor as Record<string, unknown>;
}

/**
 * Lê o estado da conversa a partir do `metadata` inteiro.
 *
 * Trata jsonb torto como AUSÊNCIA, não como erro: contagem que não é número
 * inteiro positivo vira 0, data ilegível vira `null` (e a janela a considera
 * expirada). Um `metadata` escrito à mão não pode armar o silêncio de ninguém.
 */
export function lerEstadoSemProposito(metadata: unknown): EstadoSemProposito {
  const bloco = objetoJson(objetoJson(metadata)?.sem_proposito);
  const n = bloco?.vereditos;
  const vereditos =
    typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  // A borda canônica de leitura de instante (`instanteDoBanco` aceita as DUAS
  // formas — `Date` do driver e string do jsonb — e devolve ISO ou null). Um
  // `typeof === 'string'` local seria a segunda régua de transporte, que é a
  // classe que a cerca `data-do-banco-nao-vira-texto` reprova.
  return { vereditos, ultimo_em: instanteDoBanco(bloco?.ultimo_em) };
}

/**
 * Quantos vereditos ainda valem em `now` — a janela é medida do ÚLTIMO
 * veredito, não do primeiro: uma conversa que só volta a provocar dias depois
 * começa a contagem do zero.
 */
export function vereditosNaJanela(estado: EstadoSemProposito, now: Date): number {
  if (estado.vereditos === 0 || estado.ultimo_em === null) return 0;
  const ultimo = new Date(estado.ultimo_em).getTime();
  if (!Number.isFinite(ultimo)) return 0;
  const expirou = now.getTime() - ultimo > JANELA_DOS_VEREDITOS_HORAS * 3_600_000;
  return expirou ? 0 : estado.vereditos;
}

/**
 * O veredito de AGORA conta para o silêncio?
 *
 * Três perguntas, na ordem em que barram: nível alto, veredito de verdade
 * (não falha) e negócio sem avanço. Qualquer "não" devolve 0 sem tocar no
 * banco — o `low` e o `falhou` não pagam leitura nem escrita.
 */
export function vereditoConta(input: {
  level: string;
  falhou?: boolean;
  estagio: string | null | undefined;
}): boolean {
  if (input.falhou === true) return false;
  if (input.level !== 'high') return false;
  const estagio = (input.estagio ?? 'new').toLowerCase();
  return !ESTAGIOS_COM_AVANCO.has(estagio);
}

/**
 * O contador depois de mais um veredito: soma quando dentro da janela,
 * recomeça em 1 quando expirou (ou quando nunca houve).
 */
export function contarVeredito(
  estado: EstadoSemProposito,
  now: Date,
): EstadoSemProposito {
  return {
    vereditos: vereditosNaJanela(estado, now) + 1,
    ultimo_em: now.toISOString(),
  };
}

/**
 * Registra um veredito alto na conversa e diz se ela chegou ao ponto de
 * encerrar. **Nunca lança** — falha devolve `{vereditos: 0, encerrar: false}`.
 *
 * A gravação é ler-calcular-gravar em cima de `conversations.metadata`,
 * preservando as demais chaves (`||`, e não substituição do objeto inteiro):
 * `metadata` guarda também a campanha de prospecção e as marcas de derivação.
 */
export async function registrarVereditoSemProposito(
  db: Queryable,
  input: {
    organizationId: string;
    conversationId: string;
    level: string;
    falhou?: boolean;
    estagio: string | null | undefined;
    now: Date;
    log?: Logger;
  },
): Promise<{ vereditos: number; encerrar: boolean }> {
  const nada = { vereditos: 0, encerrar: false };
  if (!vereditoConta({ level: input.level, falhou: input.falhou, estagio: input.estagio })) {
    return nada;
  }
  try {
    const { rows } = await db.query<{ metadata: unknown }>(
      `select metadata from conversations where id = $1 and organization_id = $2`,
      [input.conversationId, input.organizationId],
    );
    const linha = rows[0];
    if (linha === undefined) return nada;
    const novo = contarVeredito(lerEstadoSemProposito(linha.metadata), input.now);
    const { rowCount } = await db.query(
      `update conversations
          set metadata = coalesce(metadata, '{}'::jsonb)
                         || jsonb_build_object('sem_proposito', $3::jsonb)
        where id = $1
          and organization_id = $2`,
      [input.conversationId, input.organizationId, JSON.stringify(novo)],
    );
    if (!rowCount) return nada;
    return { vereditos: novo.vereditos, encerrar: novo.vereditos >= VEREDITOS_PARA_ENCERRAR };
  } catch (err) {
    input.log?.warn('conversa sem propósito: veredito não registrado', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return nada;
  }
}

/**
 * O que os gates enxergam — ver `GateContext.semProposito`.
 *
 * `vereditos: null` = a leitura falhou (o gate passa com `skipped:
 * 'nao_conferido'`, o fail-open-com-registro da doutrina). `undefined` no
 * contexto = o chamador não armou a trava (no-op).
 */
export interface SemPropositoDaConversa {
  vereditos: number | null;
}

/**
 * Lê a contagem desta conversa, SOB o lock do número (quem chama é o
 * `runBeforeSend`). **Nunca lança.**
 */
export async function carregarSemPropositoDaConversa(
  db: Queryable,
  input: {
    organizationId: string;
    conversationId: string;
    now: Date;
    log?: Logger;
  },
): Promise<SemPropositoDaConversa> {
  try {
    const { rows } = await db.query<{ metadata: unknown }>(
      `select metadata from conversations where id = $1 and organization_id = $2`,
      [input.conversationId, input.organizationId],
    );
    const linha = rows[0];
    if (linha === undefined) return { vereditos: null };
    return { vereditos: vereditosNaJanela(lerEstadoSemProposito(linha.metadata), input.now) };
  } catch (err) {
    input.log?.warn('conversa sem propósito: contagem não lida — envio segue', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return { vereditos: null };
  }
}

/**
 * O GATE. Puro/síncrono como os irmãos da cadeia: a contagem chega pronta no
 * contexto (lida sob o lock do número).
 *
 * Três estados: `ctx.semProposito` AUSENTE (não armado, `pass`);
 * `vereditos === null` (leitura falhou, `pass` + `nao_conferido`);
 * `vereditos >= VEREDITOS_PARA_ENCERRAR` → VETO `sem_proposito`.
 */
export const semPropositoGate: Gate = {
  name: 'sem_proposito',
  evaluate(ctx: GateContext): GateVerdict {
    const estado = ctx.semProposito;
    if (estado === undefined) return { pass: true };
    if (estado.vereditos === null) return { pass: true, skipped: 'nao_conferido' };
    if (estado.vereditos < VEREDITOS_PARA_ENCERRAR) return { pass: true };
    return {
      pass: false,
      code: CODIGO_DO_SEM_PROPOSITO,
      // Texto para o MODELO: diz o que aconteceu e o que fazer sem abrir porta
      // para ele chamar ferramenta de passagem (a lição do #5924, no teto:
      // "deixe a conversa para uma pessoa" fazia o modelo chamar handoff).
      reason:
        'esta conversa foi marcada como sem intenção real de atendimento ' +
        `(${estado.vereditos} mensagens nesse tom). Não reescreva a mensagem: ` +
        'o atendimento foi encerrado por aqui e o sistema já avisa a equipe. ' +
        'Encerre o turno sem chamar nenhuma ferramenta.',
      detail: {
        vereditos: estado.vereditos,
        vereditos_para_encerrar: VEREDITOS_PARA_ENCERRAR,
      },
    };
  },
};

/**
 * Silencia a conversa pelo caminho que o atendente já usa
 * (`conversations.bot_silenced_until`, que o botão "Devolver para a IA" limpa).
 *
 * Horizonte, nunca `'infinity'`; não encurta silêncio maior (nem o de handoff).
 * **Nunca lança**: devolve `true` quando a linha mudou.
 */
export async function silenciarConversaPorSemProposito(
  db: Queryable,
  input: {
    organizationId: string;
    conversationId: string;
    minutos?: number;
    log?: Logger;
  },
): Promise<boolean> {
  const pedido = input.minutos ?? SILENCIO_DO_SEM_PROPOSITO_MINUTOS;
  if (!(pedido > 0)) return false;
  const minutos = Math.min(Math.floor(pedido), SILENCIO_DO_SEM_PROPOSITO_MINUTOS_MAXIMO);
  try {
    const { rows } = await db.query<{ id: string }>(
      `update conversations
          set bot_silenced_until = now() + make_interval(mins => $3::int),
              last_handoff_reason = $4
        where id = $1
          and organization_id = $2
          and (bot_silenced_until is null
               or bot_silenced_until < now() + make_interval(mins => $3::int))
      returning id`,
      [input.conversationId, input.organizationId, minutos, MOTIVO_DO_SILENCIO_POR_SEM_PROPOSITO],
    );
    return rows.length > 0;
  } catch (err) {
    input.log?.warn('conversa sem propósito: conversa não silenciada', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Avisa a equipe na Central que a IA encerrou por conversa sem propósito.
 *
 * Um aviso ABERTO por conversa (dedupe `kind_ref_e_titulo`), kind `other` com
 * ref `conversation` — o botão da Central leva a `/app/inbox/<id>`. Sem kind
 * novo e sem migration, no molde do teto de respostas.
 *
 * **Nunca lança.**
 */
export async function avisarEquipeDoSemProposito(
  db: Queryable,
  input: {
    organizationId: string;
    conversationId: string;
    log?: Logger;
  },
): Promise<void> {
  try {
    await insertInboxItem(
      db,
      input.organizationId,
      {
        kind: 'other',
        severity: 'warn',
        title: TITULO_DO_AVISO_DO_SEM_PROPOSITO,
        body:
          `A IA encerrou o atendimento desta conversa depois de ${VEREDITOS_PARA_ENCERRAR} ` +
          'mensagens que pareciam só brincadeira ou falta de intenção real, e a conversa ficou ' +
          'pausada. Confira se a pessoa é cliente de verdade: se for, assuma a conversa ou ' +
          'devolva o atendimento para a IA.',
        refKind: 'conversation',
        refId: input.conversationId,
      },
      'kind_ref_e_titulo',
    );
  } catch (err) {
    input.log?.warn('conversa sem propósito: aviso na Central não gravado', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
