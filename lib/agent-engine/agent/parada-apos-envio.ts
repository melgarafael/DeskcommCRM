/**
 * PARADA DO LAÇO DEPOIS DO ENVIO FINAL DECLARADO (knob AGENT_STOP_AFTER_FINAL_SEND).
 *
 * Hoje, depois do último `send_message`, o laço chama o modelo mais uma vez só
 * para ele dizer "terminei" — um passo inteiro (~21,6 mil tokens no turno medido
 * em outubro) que não produz fato nenhum. Com o knob em `on`, o `send_message`
 * do `inbound_turn` ganha o parâmetro `encerra_turno`, e o laço para depois do
 * passo em que TODAS as condições abaixo valem:
 *
 *   1. o passo teve só `send_message`;
 *   2. todos os envios voltaram aceitos (`enviada`/`aceita_aguardando_canal`),
 *      sem `aviso` — veto, recusa, bolha que falhou ou foto que faltou voltam
 *      ao modelo como sempre;
 *   3. o modelo marcou ao menos um deles com `encerra_turno: true`;
 *   4. A TRAVA: nenhum corpo enviado NO TURNO (qualquer passo, não só o
 *      último) anuncia uma ação que ainda falta. A marca é palpite do modelo;
 *      a trava não depende dela.
 *
 * A trava reaproveita os detectores da cadeia `before_send`, sem copiá-los —
 * afrouxar um deles afrouxa os dois lados, e é de propósito. A liberação segue a
 * regra do `casePromiseGate` (before-send.ts): promessa de HUMANO só é cumprida
 * por passagem com `ok` ou caso aberto; promessa de RETORNO, também por
 * follow-up agendado. Diferente do gate, ela vale com `cases_enabled=false`, que
 * é o padrão do clone — é nesse cenário que "vou chamar alguém da equipe" passa
 * pela cadeia, e a ordem que o produto prescreve é avisar ANTES e só então
 * chamar `request_human_handoff`.
 *
 * O sucesso da passagem é lido do RESULTADO em `steps`, não de
 * `passouParaAEquipe`: aquela flag liga antes do resultado e continua `true`
 * quando o payload é recusado. Caso aberto e follow-up chegam por leitor do
 * closure do turno porque as flags só ligam em sucesso.
 */
import type { StopCondition, ToolSet } from 'ai';
import { z } from 'zod';

import { anunciaVerificacaoDeAgenda } from '../guardrails/before-send';
import { detectHumanPromise } from '../guardrails/human-promise';
import { detectarPromessaDeRetornoDoAssistente } from '../guardrails/retorno-do-assistente';
import { ENVIAR_RESPOSTA_PRONTA } from './resposta-pronta';

/** `off` = hoje, byte a byte; `observe` = só expõe e registra a marca; `on` = para. */
export type ModoDaParada = 'off' | 'observe' | 'on';

/**
 * O campo acrescentado ao schema do `send_message` com o knob ≠ off, e só no
 * `inbound_turn` de produção. `AGENT_TOOL_DEFS` não muda: com `off` o prefixo é
 * o de sempre.
 */
export const CAMPO_ENCERRA_TURNO = {
  encerra_turno: z
    .boolean()
    .optional()
    .describe(
      'true SÓ se esta é sua última ação neste turno. Se depois dela você ainda vai chamar ' +
        'qualquer ferramenta (outra mensagem, passar para a equipe, agendar retorno, registrar ' +
        'nota, etiqueta ou estágio), não marque. Marcar não dispensa nenhuma dessas ações.',
    ),
};

/** Os envios que respondem ao cliente: o texto do modelo e a resposta que o sistema montou. */
const ENVIOS_DE_TEXTO: ReadonlySet<string> = new Set(['send_message', ENVIAR_RESPOSTA_PRONTA]);

/** `simulated` (prévia) fica fora: a prévia nunca para. */
const ENVIO_ACEITO: ReadonlySet<string> = new Set(['enviada', 'aceita_aguardando_canal']);

function campo(valor: unknown, chave: string): unknown {
  if (typeof valor !== 'object' || valor === null) return undefined;
  return (valor as Record<string, unknown>)[chave];
}

function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor : '';
}

/**
 * True quando o corpo anuncia uma ação que ainda não aconteceu neste turno —
 * aí o laço NÃO para, qualquer que seja a marca. Agenda ("vou verificar os
 * horários e já te aviso") nunca é liberada: a ação anunciada é do próprio laço.
 */
export function envioAnunciaAcaoSeguinte(
  body: string,
  handoffKeywords: readonly string[],
  feito: { humanoAcionado: boolean; retornoGarantido: boolean },
): boolean {
  return (
    anunciaVerificacaoDeAgenda(body) ||
    (!feito.humanoAcionado && detectHumanPromise(body, handoffKeywords)) ||
    (!feito.retornoGarantido && detectarPromessaDeRetornoDoAssistente(body))
  );
}

/**
 * O `code` do erro de ensino que a cadeia devolveu ao modelo (veto), quando houve.
 * Um veto NÃO é envio: `ok` é false e o corpo não chegou ao cliente. Quem precisa
 * saber se a promessa foi barrada (e não cumprida) lê daqui.
 */
function codigoDoErro(valor: unknown): string | undefined {
  const erro = campo(campo(valor, 'error'), 'code');
  return typeof erro === 'string' ? erro : undefined;
}

export interface OpcoesDaParada {
  handoffKeywords: readonly string[];
  casoAbertoNesteTurno: () => boolean;
  retornoAgendadoNesteTurno: () => boolean;
}

type Passos = Parameters<StopCondition<ToolSet>>[0]['steps'];

/**
 * "Um momento, vou conferir o preço": o corpo é a espera, não a resposta. Só o corte
 * pelo custo máximo lê isto — no laço normal o modelo consulta e responde em seguida.
 */
const ANUNCIA_CONSULTA =
  /\b(?:vou|vamos|deixa eu|deixe-me|estou|estamos)\s+(?:(?:te|ja|so|aqui|rapidinho)\s+)*(?:verific|confer|confir|consult|chec|olh|busc|procur|pesquis|levant|ver\b|vendo\b)|\b(?:um|so um|1)\s+(?:momento|momentinho|instante|minuto|minutinho|segundo)\b/i;

const anunciaConsulta = (body: string): boolean =>
  ANUNCIA_CONSULTA.test(body.normalize('NFD').replace(/\p{M}/gu, ''));

/**
 * O cliente já tem a resposta deste turno? Sim quando a passagem para uma pessoa
 * foi feita, ou quando o último passo que enviou teve tudo aceito, o que saiu nele
 * não foi só "vou conferir", e nenhum corpo do turno deve uma ação. O que o modelo
 * fez depois do envio (nota, etiqueta, consulta) não muda o que o cliente recebeu.
 *
 * É a leitura do corte pelo custo máximo, que não depende do knob nem da marca
 * `encerra_turno`. Na dúvida responde `false`: a conversa vai para uma pessoa.
 */
export function criarRespostaJaEntregue(opcoes: OpcoesDaParada): StopCondition<ToolSet> {
  return ({ steps }) => {
    if (passagemFeita(steps)) return true;
    const passo = steps.findLast((s) => s.toolCalls.some((c) => ENVIOS_DE_TEXTO.has(c.toolName)));
    const envios = passo?.toolCalls.filter((c) => ENVIOS_DE_TEXTO.has(c.toolName)) ?? [];
    const aceitos =
      passo?.toolResults.filter((r) => ENVIOS_DE_TEXTO.has(r.toolName) && envioAceito(r.output)) ?? [];
    return (
      envios.length > 0 &&
      aceitos.length === envios.length &&
      !aceitos.every((r) => anunciaConsulta(texto(campo(r.input, 'body')))) &&
      !haAcaoPendente(steps, opcoes)
    );
  };
}

/**
 * A mesma pergunta para o que uma tentativa ANTERIOR do job enviou: os passos dela não
 * existem mais, só os corpos, do mais antigo ao mais novo. O que ela prometeu e talvez
 * tenha feito (passagem, retorno) não dá para conferir daqui, e conta como devido.
 */
export function corposJaRespondem(corpos: readonly string[], handoffKeywords: readonly string[]): boolean {
  const ultimo = corpos.at(-1);
  if (ultimo === undefined || anunciaConsulta(ultimo)) return false;
  const feito = { humanoAcionado: false, retornoGarantido: false };
  return !corpos.some((corpo) => envioAnunciaAcaoSeguinte(corpo, handoffKeywords, feito));
}

function passagemFeita(steps: Passos): boolean {
  return steps.some((s) =>
    s.toolResults.some(
      (r) => r.toolName === 'request_human_handoff' && campo(r.output, 'ok') === true,
    ),
  );
}

function envioAceito(output: unknown): boolean {
  return (
    campo(output, 'ok') === true &&
    ENVIO_ACEITO.has(texto(campo(output, 'status'))) &&
    campo(output, 'aviso') === undefined
  );
}

export function criarParadaAposEnvioFinal(opcoes: OpcoesDaParada): StopCondition<ToolSet> {
  return ({ steps }) => {
    const passo = steps.at(-1);
    if (passo === undefined || passo.toolCalls.length === 0) return false;
    // Chamada que lançou ou com argumento inválido não tem resultado: não é envio aceito.
    if (passo.toolResults.length !== passo.toolCalls.length) return false;
    if (!passo.toolCalls.every((c) => c.toolName === 'send_message')) return false;
    if (!passo.toolResults.every((r) => envioAceito(r.output))) return false;
    if (!passo.toolResults.some((r) => campo(r.input, 'encerra_turno') === true)) return false;
    return !haAcaoPendente(steps, opcoes);
  };
}

/** A trava: algum corpo do turno anunciou (ou teve vetada) uma ação que ainda falta. */
function haAcaoPendente(steps: Passos, opcoes: OpcoesDaParada): boolean {
  const humanoAcionado = opcoes.casoAbertoNesteTurno() || passagemFeita(steps);
  const retornoGarantido = humanoAcionado || opcoes.retornoAgendadoNesteTurno();
  // #5525 — a promessa de PASSAGEM VETADA também segura o laço. O `casePromiseGate`
  // barra, com os casos desligados, o aviso de passagem que sairia sem
  // `request_human_handoff`; o veto devolve o erro ao modelo, mas o envio NÃO conta
  // como aceito (`ok` é false), e sem esta leitura a trava enxergaria um turno sem
  // promessa nenhuma e pararia no próximo envio neutro — deixando o modelo sem o
  // passo em que ele chama a tool. O cliente ficaria com a promessa retida e sem
  // passagem, que é metade do defeito que o gate veio fechar (a outra metade é a
  // promessa sair sozinha). Vale só enquanto a passagem não aconteceu.
  const promessaDePassagemVetada =
    !humanoAcionado &&
    steps.some((s) =>
      s.toolResults.some(
        (r) =>
          r.toolName === 'send_message' &&
          codigoDoErro(r.output) === 'handoff_promise_without_handoff',
      ),
    );
  if (promessaDePassagemVetada) return true;
  // A trava olha TODO envio que saiu no turno, não só o do último passo: o
  // modelo manda 2-4 mensagens seguidas, e a promessa feita no passo 1 sem
  // marca continua devendo a ação quando o passo 2 marca um corpo neutro.
  return steps.some((s) =>
    s.toolResults.some(
      (r) =>
        r.toolName === 'send_message' &&
        campo(r.output, 'ok') === true &&
        envioAnunciaAcaoSeguinte(texto(campo(r.input, 'body')), opcoes.handoffKeywords, {
          humanoAcionado,
          retornoGarantido,
        }),
    ),
  );
}
