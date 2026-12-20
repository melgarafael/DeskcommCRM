/**
 * Recorte 5 do #636 — o cliente pediu uma pessoa, ou pediu para parar?
 *
 * As duas detecções que o turno REAL faz sobre o que o cliente escreveu e ainda não
 * teve resposta, antes das réguas de `atendimento.ts` e antes do modelo. Saíram de
 * `inbound-turn.ts` sem mudar o que fazem: mesmos avisos, mesmas escritas, mesma
 * ordem, mesmos textos.
 *
 * A ORDEM é de quem chama, e é contrato: pessoa antes de parar. Quem pede os dois na
 * mesma rajada é cliente ativo, e o texto, o título na Central e o motivo gravado são
 * os de quem pediu uma pessoa.
 *
 * Devolvem `true` quando o turno acaba aqui: o aviso e a passagem já saíram.
 *
 * Não roda em prévia: o Testar responde, e não chama ninguém.
 *
 * O modo assistido tem as suas (`deteccoesDeterministicasDoAssistido`), e não são
 * estas: lá o contexto pode não ter sido lido, e o resumo é montado antes do aviso.
 */
import { montarBriefingDaPassagem, type EntradaDoBriefing } from '@/lib/escalacao/briefing-da-passagem';

import { matchesHandoffKeyword } from '../agent-config';
import {
  avisarLeadDaEscalacao,
  type AvisoDeEscalacaoIds,
  type AvisoDeEscalacaoOpts,
} from '../aviso-de-escalacao';
import {
  detectAmbiguousOptOut,
  detectHumanHandoffRequest,
  ehRespostaDeRobo,
  performHumanHandoff,
  type MensagemDoHistorico,
} from '../human-handoff';
import type { TurnoNoPortao } from './atendimento';
import { ehPalavraDeOptOutIsolada } from '@/lib/opt-out/deteccao';
import { recusaRegistrada } from '@/lib/lgpd/recusa-registrada';
import { textoDaConfirmacaoDeOfertas } from '@/lib/opt-out/saida-de-marketing';

/** O que o turno já tem em memória quando julga os pedidos. Nada aqui é lido do banco. */
export interface PedidosDoCliente {
  /** O que o cliente disse e ainda não foi respondido. */
  inboundsPendentes: string[];
  /** O histórico que o modelo leria: é dele que sai a marca de automação. */
  historico: readonly MensagemDoHistorico[];
  checkpoint: EntradaDoBriefing['checkpoint'];
  idioma: EntradaDoBriefing['idioma'];
  /** O título na Central de quem pediu para parar: o mesmo do modo assistido. */
  tituloDoPedidoDeParar: string;
  /** Montado só quando um pedido casa: o canal e o relógio são os daquele instante. */
  avisoDaEscalacao: () => {
    ids: AvisoDeEscalacaoIds;
    base: Omit<AvisoDeEscalacaoOpts, 'motivo'>;
  };
}

type TurnoDoPedido = Pick<
  TurnoNoPortao,
  'pool' | 'job' | 'tenantId' | 'leadId' | 'conversationId' | 'agentConfig' | 'log'
>;

/**
 * F4-06 (acceptance 1): detecção DETERMINÍSTICA (regex PT-BR, sem LLM) de pedido explícito
 * de atendimento humano na última mensagem do lead. Handoff é cidadão de 1ª classe (exigência
 * Meta fiscalizada, blueprint 5.5) — dispara ANTES do modelo: o bot não gasta LLM.
 * A ação (CRM force_human + cache + cancela crons + inbox) é idempotente.
 *
 * ⚠️ ORDEM: AVISA e SÓ ENTÃO silencia. Não é preferência de redação — é a única
 * ordem que funciona. `performHumanHandoff` grava `contacts.force_human = true`,
 * e o gate 1 da cadeia (`stopGate`) lê `(is_blocked or force_human)` DIRETO da
 * fonte, sob o lock, a cada tentativa de envio. Avisar depois seria avisar
 * ninguém: a própria trava que a passagem acabou de armar veta a mensagem.
 *
 * A GUARDA DO MENU DE ROBÔ (issue 3106): o casamento determinístico segue
 * existindo, mas NÃO passa a conversa quando o que casou é fala de automação do
 * outro lado — menu de opções numeradas ("4 - Falar com um atendente"), mensagem
 * que se declara robô, ou saudação que chega segundos depois do NOSSO disparo de
 * Prospecção/campanha (`ehRespostaDeRobo`). Nesses casos o turno segue para o
 * MODELO, que vê a mensagem e já sabe reconhecer robô — o desenho do autor da
 * issue. A guarda roda aqui, no mesmo ponto onde a detecção sempre rodou (antes
 * do modelo e sem gastar token quando ela barra). Ela vale também para a
 * palavra-chave CONFIGURADA na tela (#6390, doc 520): é uma guarda só sobre as
 * duas regras, porque fora dela a palavra reabria o buraco que a 3106 fechou.
 */
export async function passarQuemPediuPessoa(
  { pool, job, tenantId, leadId, conversationId, agentConfig, log }: TurnoDoPedido,
  { inboundsPendentes, historico, checkpoint, idioma, avisoDaEscalacao }: PedidosDoCliente,
): Promise<boolean> {
  if (
    inboundsPendentes.some(
      (texto) =>
        (detectHumanHandoffRequest(texto) ||
          (agentConfig !== null && matchesHandoffKeyword(texto, agentConfig.handoffKeywords))) &&
        !ehRespostaDeRobo(texto, historico),
    )
  ) {
    const aviso = await avisarLeadDaEscalacao(pool, avisoDaEscalacao().ids, {
      ...avisoDaEscalacao().base,
      motivo: 'pediu_humano',
    });
    // `inboundsPendentes` JÁ está em memória: a fala literal do
    // cliente entra no briefing a custo zero. É a diferença entre quem assume
    // ler "o cliente pediu uma pessoa" e ler o que ele de fato escreveu.
    const briefing = montarBriefingDaPassagem({
      checkpoint,
      pendentesDoCliente: inboundsPendentes,
      motivo: { codigo: 'requested_human' },
      idioma,
    });
    await performHumanHandoff(
      pool,
      { tenantId, leadId, conversationId },
      {
        reason: 'requested_human',
        conversationSummary: briefing.body,
        passagem: { origem: 'pedido_explicito', motivoCodigo: 'requested_human', briefing },
        avisoAoLead: aviso,
        log,
      },
    );
    log.info('handoff humano acionado por pedido explícito do lead (detecção determinística)', {
      kind: job.kind,
      lead_avisado: aviso.avisado,
    });
    return true; // bot silencia: o aviso já saiu, e nada mais sai neste turno
  }
  return false;
}

/**
 * F4-07: STOP AMBÍGUO ("para de me mandar isso", "não quero mais receber", "me tira da
 * lista", ou a palavra-chave STOP/PARAR/SAIR sozinha). Detecção CONSERVADORA — na dúvida
 * é STOP: o bot silencia JÁ (sem LLM, sem envio) via o MESMO mecanismo durável do handoff
 * (bot_silenced_until='infinity', que SOBREVIVE à leitura do CRM que sobrescreve o cache
 * is_opted_out) e escala à inbox para o humano confirmar o opt-out real (is_blocked) no
 * CRM. Cancela os follow-ups agendados de tabela. Nada disso reverte (regra dura nº 2).
 */
/**
 * #6433 — o contato já está na recusa de marketing (`contacts.consent.marketing`,
 * a régua única `recusaRegistrada`)? Leitura que falha devolve `false` (volta ao
 * caminho conservador de sempre: aviso genérico e passagem a humano), nunca um
 * estado que não foi lido.
 */
async function contatoJaNaoQuerOfertas(
  pool: TurnoDoPedido['pool'],
  tenantId: string,
  leadId: string,
): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ consent: unknown }>(
      'select consent from public.contacts where organization_id = $1 and id = $2',
      [tenantId, leadId],
    );
    return recusaRegistrada(rows[0]?.consent, 'marketing');
  } catch {
    return false;
  }
}

export async function passarQuemPediuParaParar(
  { pool, job, tenantId, leadId, conversationId, log }: TurnoDoPedido,
  { inboundsPendentes, checkpoint, idioma, tituloDoPedidoDeParar, avisoDaEscalacao }: PedidosDoCliente,
): Promise<boolean> {
  if (inboundsPendentes.some((texto) => detectAmbiguousOptOut(texto))) {
    // #6433 — O contato que respondeu à palavra isolada (STOP/PARAR/SAIR) numa
    // mensagem de Marketing já recebeu o estado «não quer ofertas» na
    // ingestão. Aqui só sai a CONFIRMAÇÃO e o turno acaba: sem passagem a
    // humano e sem silenciar o bot, porque ele continua podendo receber os
    // fluxos de Serviço. Frase ambígua ("para de me mandar isso") não entra
    // aqui: segue o caminho de sempre, que escala para uma pessoa.
    if (
      inboundsPendentes.some((texto) => ehPalavraDeOptOutIsolada(texto)) &&
      (await contatoJaNaoQuerOfertas(pool, tenantId, leadId))
    ) {
      const aviso = await avisarLeadDaEscalacao(pool, avisoDaEscalacao().ids, {
        ...avisoDaEscalacao().base,
        motivo: 'suspeita_de_opt_out',
        textoProprio: textoDaConfirmacaoDeOfertas(idioma),
      });
      log.info("palavra isolada em Marketing — confirmação de 'não quer ofertas' enviada sem escalar", {
        kind: job.kind,
        lead_avisado: aviso.avisado,
      });
      return true; // a confirmação já saiu; nada mais sai neste turno
    }
    // O aviso daqui NÃO fala em atendente — quem pediu para parar não quer ouvir
    // sobre atendimento (`textoDoAviso`, motivo `suspeita_de_opt_out`). Ele
    // CONFIRMA a parada, que é o padrão de mensageria para um opt-out, e diz que
    // uma pessoa vai conferir. Sair calado deixaria a pessoa sem saber se o
    // pedido dela foi ouvido — e ela pediu justamente para ser ouvida.
    const aviso = await avisarLeadDaEscalacao(pool, avisoDaEscalacao().ids, {
      ...avisoDaEscalacao().base,
      motivo: 'suspeita_de_opt_out',
    });
    const briefing = montarBriefingDaPassagem({
      checkpoint,
      pendentesDoCliente: inboundsPendentes,
      motivo: { codigo: 'suspected_optout' },
      idioma,
    });
    await performHumanHandoff(
      pool,
      { tenantId, leadId, conversationId },
      {
        reason: 'suspected_optout',
        conversationSummary: briefing.body,
        inboxTitle: tituloDoPedidoDeParar,
        passagem: { origem: 'opt_out_provavel', motivoCodigo: 'suspected_optout', briefing },
        avisoAoLead: aviso,
        log,
      },
    );
    log.info('possível opt-out detectado no inbound — bot silenciado e escalado ao humano', {
      kind: job.kind,
      lead_avisado: aviso.avisado,
    });
    return true; // bot silencia: a confirmação já saiu, e nada mais sai neste turno
  }
  return false;
}
