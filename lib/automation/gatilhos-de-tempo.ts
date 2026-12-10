/**
 * Os dois gatilhos por TEMPO (issue #1540): "N dias sem mensagem" e "N dias na
 * mesma etapa".
 *
 * ═══ POR QUE ESTES DOIS NÃO PARECEM COM OS OUTROS GATILHOS ═══
 *
 * Todos os gatilhos event-driven nascem de uma linha no `event_log`: a mensagem
 * chega, a etapa muda, a tag é posta. Silêncio e etapa parada são o contrário —
 * são AUSÊNCIA de coisa por um período, e ausência não gera evento. Quem os
 * transforma em acontecimento é o relógio: a varredura
 * `app/api/v1/cron/lead-time-triggers`, no mesmo modelo da
 * `lead-date-field-due` (regras primeiro, organização depois, trava no
 * `event_log`).
 *
 * ═══ A ÂNCORA É O QUE FAZ O REARME EXISTIR ═══
 *
 * A trava de disparo é `regra:negócio:ÂNCORA`, e não `regra:negócio` — é a
 * diferença entre "dispara uma vez para sempre" (o defeito corrigido do
 * `lead.date_field_due`) e "dispara uma vez POR EPISÓDIO":
 *
 *   - silêncio: a âncora é o instante da última mensagem da direção escolhida
 *     (`conversations.last_*_at`), ou o nascimento do negócio quando nunca houve
 *     mensagem. Chegou mensagem nova, a âncora mudou, a trava não casa mais — e
 *     o relógio só volta a zerar N dias depois.
 *   - etapa parada: a âncora é `crm_leads.stage_changed_at` (migration 0071 —
 *     carimbada por trigger, preenchida com `created_at` no backfill). Card
 *     arrastado, âncora mudou, mesma regra reavaliada do zero.
 *
 * A mesma chave no `event_log` é também o que impede a segunda tarefa: a
 * varredura roda de hora em hora, o silêncio continua valendo por dias, e sem a
 * âncora na chave a regra emitiria um evento por rodada.
 *
 * Este módulo é PURO de propósito — não importa cliente de banco, env nem fuso.
 * O schema da API, o editor de regras (que roda no NAVEGADOR) e a varredura
 * leem a mesma configuração daqui.
 *
 * ═══ E QUANDO? (#4595, saída 2) ═══
 *
 * A espera diz HÁ QUANTO TEMPO; ela não diz em que dia da semana nem a que hora
 * o aviso pode sair — até aqui a primeira rodada da varredura depois do prazo
 * disparava, fosse 3h de domingo ou meio-dia de terça. `agenda` (opcional) é a
 * janela de relógio da regra, no fuso da organização: "só na sexta às 18h". A
 * leitura mora em `lib/automation/gatilho-de-agenda.ts` (puro, o mesmo do
 * editor) e a decisão "é hora agora?" em `eHoraDoDisparoDaAgenda`
 * (`lib/automation/cron-de-data.ts`). Ausente é o comportamento de sempre.
 */
import { lerAgendaDoGatilho, type AgendaDoGatilho } from "./gatilho-de-agenda";

/** O nome do gatilho de silêncio no `event_log`, na regra e no rótulo da tela. */
export const GATILHO_SILENCIO = "lead.silent_for";

/** O nome do gatilho de etapa parada no `event_log`, na regra e no rótulo. */
export const GATILHO_ETAPA_PARADA = "lead.stage_stale";

/**
 * As três direções do silêncio, na pergunta que o operador faz: silêncio de
 * QUEM?
 *
 * `da_equipe` = a equipe não manda mensagem (última saída velha);
 * `do_cliente` = o cliente não responde (última entrada velha);
 * `qualquer` = ninguém falou (última mensagem de qualquer lado velha).
 */
export const DIRECOES_DO_SILENCIO = ["da_equipe", "do_cliente", "qualquer"] as const;
export type DirecaoDoSilencio = (typeof DIRECOES_DO_SILENCIO)[number];

/**
 * Dez anos de silêncio é dedo no teclado, não regra. Abaixo de 1 dia é flood.
 *
 * Este piso continua sendo o piso de `dias` — a janela em HORAS (#5356) não o
 * afrouxa: ela é outra unidade, com piso próprio, e quem está em `dias` segue
 * esperando pelo menos 1 dia.
 */
export const DIAS_MIN = 1;
export const DIAS_MAX = 3650;

/**
 * A faixa da janela em HORAS (#5356, parte 2): de 12 a 72.
 *
 * Por que existe: lead novo que chega ao topo da faixa de nota não pode esperar
 * um dia inteiro para o card andar — 24h já é tarde. `dias` só aceita inteiro e
 * `DIAS_MIN` é 1, então 12 horas não eram representáveis.
 *
 * Por que 12 é o piso: abaixo disso a varredura (de hora em hora) dispararia
 * para uma espera que ainda nem é espera — é o mesmo anti-flood de `DIAS_MIN`,
 * na escala da hora. Por que 72 é o teto: três dias em horas já são dias; acima
 * disso a regra em dias diz a mesma coisa sem ambiguidade.
 */
export const HORAS_MIN = 12;
export const HORAS_MAX = 72;

/**
 * As direções que aceitam a janela em HORAS — as que medem a espera do CLIENTE.
 *
 * `da_equipe` (a equipe não falou) é cobrança interna e segue em dias: um
 * lembrete de 12h para a equipe é ruído, não urgência de cliente. `qualquer`
 * também segue em dias: ela mede `last_message_at`, que o PRÓPRIO envio da
 * automação reabre — em horas, uma regra que manda mensagem voltaria a disparar
 * a cada 12h no mesmo contato, inclusive em quem nunca respondeu, e o piso
 * anti-flood de 1 dia cairia pela metade (doc 439, opção A). A direção
 * `nunca_respondeu` entra aqui quando ela existir (parte 1 desta família): ela
 * também olha a entrada.
 */
export const DIRECOES_COM_HORAS = ["do_cliente"] as const;

/**
 * A janela do silêncio: dias OU horas, nunca os dois.
 *
 * `dias: null` só acontece com `horas` preenchido — é o que permite a mesma
 * regra, a mesma varredura e a mesma trava de episódio servirem às duas
 * unidades sem inventar um segundo gatilho.
 */
export interface ConfigDoSilencio {
  /** Dias sem mensagem na direção escolhida; `null` quando a janela é em horas. */
  dias: number | null;
  /** Horas sem mensagem (12..72, só nas `DIRECOES_COM_HORAS`); `null` em dias. */
  horas: number | null;
  direcao: DirecaoDoSilencio;
  /** Recorte de funil. `null` = todos os funis da organização. */
  pipeline_id: string | null;
  /**
   * Lead com compromisso futuro não gera lembrete (mesma proteção que as ações
   * de mensagem já aplicam — `lib/agenda/protecao-followup.ts`).
   */
  proteger_pela_agenda: boolean;
  /**
   * QUANDO a varredura pode disparar (#4595, saída 2): dia da semana + hora no
   * fuso da organização.
   *
   * AUSENTE é o modo de sempre — a primeira rodada depois de cumprido o prazo
   * dispara, em qualquer dia e hora. A chave só aparece quando a regra escolhe
   * um relógio, e é por isso que ela é opcional: regra gravada antes desta
   * feature não ganha um campo novo, e o comportamento dela não muda.
   */
  agenda?: AgendaDoGatilho;
}

/** O que a regra guarda em `automation_rules.trigger_config` — etapa parada. */
export interface ConfigDaEtapaParada {
  /** Dias na MESMA etapa. */
  dias: number;
  pipeline_id: string | null;
  /** Recorte de etapa. `null` = qualquer etapa. */
  stage_id: string | null;
  proteger_pela_agenda: boolean;
  /** Mesma janela de relógio do silêncio (#4595) — ver `ConfigDoSilencio.agenda`. */
  agenda?: AgendaDoGatilho;
}

function textoOuNulo(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function booleano(v: unknown, padrao = false): boolean {
  return typeof v === "boolean" ? v : padrao;
}

/**
 * Lê a configuração do gatilho como ela veio do banco (jsonb) ou da tela.
 *
 * Devolve `null` para linha malformada em vez de estourar: a varredura roda
 * para todas as organizações, e uma regra torta não pode derrubar as irmãs —
 * ela simplesmente não casa. É também o que o schema da API usa para recusar,
 * na criação, o que o operador mandaria errado.
 */
export function configDoSilencio(bruto: unknown): ConfigDoSilencio | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const {
    dias,
    horas,
    direcao,
    pipeline_id: pipelineId,
    proteger_pela_agenda: proteger,
    agenda: agendaBruta,
  } = bruto as Record<string, unknown>;
  if (typeof direcao !== "string" || !(DIRECOES_DO_SILENCIO as readonly string[]).includes(direcao)) {
    return null;
  }
  // Agenda torta derruba SÓ esta regra (a varredura roda para todas as
  // organizações): `null` aqui é a mesma resposta de qualquer outra linha torta.
  const leituraDaAgenda = lerAgendaDoGatilho(agendaBruta);
  if (leituraDaAgenda.estado === "invalida") return null;
  const agenda = leituraDaAgenda.estado === "ok" ? leituraDaAgenda.agenda : null;
  // Dias e horas juntos seriam duas janelas para o mesmo disparo e não há como
  // dizer qual vale; nenhum dos dois é regra sem janela. Os dois casos recusam.
  const temDias = dias !== undefined && dias !== null;
  const temHoras = horas !== undefined && horas !== null;
  if (temDias === temHoras) return null;

  let janelaEmDias: number | null = null;
  let janelaEmHoras: number | null = null;
  if (temDias) {
    if (!Number.isInteger(dias)) return null;
    const n = dias as number;
    if (n < DIAS_MIN || n > DIAS_MAX) return null;
    janelaEmDias = n;
  } else {
    if (!Number.isInteger(horas)) return null;
    const n = horas as number;
    if (n < HORAS_MIN || n > HORAS_MAX) return null;
    if (!(DIRECOES_COM_HORAS as readonly string[]).includes(direcao)) return null;
    janelaEmHoras = n;
  }

  return {
    dias: janelaEmDias,
    horas: janelaEmHoras,
    direcao: direcao as DirecaoDoSilencio,
    pipeline_id: textoOuNulo(pipelineId),
    proteger_pela_agenda: booleano(proteger),
    ...(agenda ? { agenda } : {}),
  };
}

export function configDaEtapaParada(bruto: unknown): ConfigDaEtapaParada | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const {
    dias,
    pipeline_id: pipelineId,
    stage_id: stageId,
    proteger_pela_agenda: proteger,
    agenda: agendaBruta,
  } = bruto as Record<string, unknown>;
  if (!Number.isInteger(dias)) return null;
  const n = dias as number;
  if (n < DIAS_MIN || n > DIAS_MAX) return null;
  const leituraDaAgenda = lerAgendaDoGatilho(agendaBruta);
  if (leituraDaAgenda.estado === "invalida") return null;
  return {
    dias: n,
    pipeline_id: textoOuNulo(pipelineId),
    stage_id: textoOuNulo(stageId),
    proteger_pela_agenda: booleano(proteger),
    ...(leituraDaAgenda.estado === "ok" ? { agenda: leituraDaAgenda.agenda } : {}),
  };
}

/**
 * A coluna de `conversations` que responde pela direção escolhida.
 *
 * É a coluna, não um predicado: a varredura lê as três do mesmo jeito e o
 * recorte vira um nome de coluna no `select`, não uma consulta por direção.
 */
export function colunaDaDirecao(direcao: DirecaoDoSilencio): string {
  return direcao === "da_equipe"
    ? "last_outbound_at"
    : direcao === "do_cliente"
      ? "last_inbound_at"
      : "last_message_at";
}

/** A janela em uma unidade só — o que a varredura precisa para medir a espera. */
export type JanelaDoSilencio = { unidade: "dias" | "horas"; valor: number };

/**
 * A janela da regra, já na unidade dela.
 *
 * `configDoSilencio` garante exatamente uma das duas preenchida, então o
 * `as number` abaixo não esconde linha torta: ela nem chega aqui.
 */
export function janelaDoSilencio(config: ConfigDoSilencio): JanelaDoSilencio {
  return config.horas !== null
    ? { unidade: "horas", valor: config.horas }
    : { unidade: "dias", valor: config.dias as number };
}

/**
 * A âncora da ESPERA DO CLIENTE em horas (#5356, parte 2), ou `null` quando a
 * espera ainda não chegou ao teto da janela.
 *
 * A referência é SÓ a última mensagem de ENTRADA: horas é a unidade de quem já
 * falou e está esperando resposta. Sem entrada nenhuma não existe espera de
 * cliente para medir — esse é o caso "nunca respondeu", que é outro episódio e
 * tem âncora própria (a primeira saída), e por isso aqui NÃO se cai no
 * nascimento do negócio como em `ancoraDoSilencio`. Cair nele trataria contato
 * nunca abordado como cliente esperando, que é exatamente o defeito da #5347.
 *
 * Devolve o ISO da referência — a âncora da trava: mensagem nova do cliente
 * muda a âncora, e a regra volta a valer para o episódio seguinte.
 */
export function ancoraDaEsperaDoCliente(
  ultimaMensagemDoCliente: string | null,
  agora: Date,
  horas: number,
): string | null {
  if (!ultimaMensagemDoCliente) return null;
  const referencia = Date.parse(ultimaMensagemDoCliente);
  if (Number.isNaN(referencia)) return null;
  if (agora.getTime() - referencia < horas * 3_600_000) return null;
  return new Date(referencia).toISOString();
}

/**
 * A âncora do silêncio, ou `null` quando ainda não se passaram N dias.
 *
 * `ultimaMensagem` é o maior `last_*_at` do contato nas conversas dele (pode
 * ser `null`: contato que nunca falou). `nascidoEm` é o nascimento do NEGÓCIO —
 * é a referência de um contato que nunca teve mensagem, senão uma regra de 7
 * dias dispararia para um lead criado ontem.
 *
 * Devolve o ISO da referência (a âncora da trava), porque é ela quem muda quando
 * a mensagem nova chega.
 */
export function ancoraDoSilencio(
  ultimaMensagem: string | null,
  nascidoEm: string,
  agora: Date,
  dias: number,
): string | null {
  const referencia = Date.parse(ultimaMensagem ?? "") || Date.parse(nascidoEm);
  if (Number.isNaN(referencia)) return null;
  if (agora.getTime() - referencia < dias * 86_400_000) return null;
  return new Date(referencia).toISOString();
}

/**
 * A âncora da etapa parada, ou `null` quando o negócio está na etapa há menos
 * de N dias. `stage_changed_at` nunca é nulo na prática (trigger da 0071 com
 * default e backfill), mas uma linha antiga sem carimbo não pode virar disparo
 * — devolve `null` e a regra espera o próximo carimbo.
 */
export function ancoraDaEtapa(
  stageChangedAt: string | null,
  agora: Date,
  dias: number,
): string | null {
  if (!stageChangedAt) return null;
  const entrada = Date.parse(stageChangedAt);
  if (Number.isNaN(entrada)) return null;
  if (agora.getTime() - entrada < dias * 86_400_000) return null;
  return new Date(entrada).toISOString();
}

/**
 * A chave do "já disparei": regra + negócio + ÂNCORA.
 *
 * Sem a âncora a mesma regra valeria para sempre para o mesmo negócio (o defeito
 * do `lead.date_field_due`); com ela, cada episódio de silêncio — e cada entrada
 * em etapa — é um disparo novo, e nenhum dos dois dispara duas vezes enquanto a
 * âncora não mudar.
 */
export function chaveDeDisparoTemporal(regraId: string, leadId: string, ancora: string): string {
  return `${regraId}:${leadId}:${ancora}`;
}

/**
 * Tira do lote quem já disparou ESTA regra com a MESMA âncora.
 *
 * Devolve os pares que ainda podem emitir, na ordem de entrada — quem já foi
 * emitido (mesma âncora) some; quem mudou de âncora volta a ser elegível.
 */
export function naoDisparadosTemporais(
  candidatos: ReadonlyArray<{ leadId: string; ancora: string }>,
  jaEmitidos: ReadonlySet<string>,
  regraId: string,
): Array<{ leadId: string; ancora: string }> {
  return candidatos.filter((c) => !jaEmitidos.has(chaveDeDisparoTemporal(regraId, c.leadId, c.ancora)));
}
