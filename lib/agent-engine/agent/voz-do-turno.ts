/**
 * A DECISÃO "O AGENTE FALA NESTE TURNO?" — Fase 6b do plano de voz
 * (`docs/superpowers/plans/2026-10-29-voz-elevenlabs.md`).
 *
 * Resolvida UMA vez por turno (não por chamada de `send_message`): a
 * pergunta não muda entre tentativas do MESMO turno, e resolver credencial a
 * cada bolha pagaria uma ida ao banco por mensagem sem motivo.
 *
 * Falha SEMPRE para texto, nunca para "turno travado": sem credencial, sem
 * `voice_id` configurado, ou qualquer erro de rede com o ElevenLabs, a
 * resposta é `null` — "não fale agora" — e quem chama segue pelo caminho de
 * bolhas de texto de sempre. Voz é um EXTRA sobre um caminho que já
 * funciona; travar o turno por causa dela seria pior que nunca ter oferecido.
 */
import type pg from 'pg';

import { resolveOrgLlmConfig, type LlmEdgeConfig } from '../edge/llm/credentials';
import { aplicarOrcamento, LlmBudgetExceededError, type RastroDaChamada } from '../edge/llm/run-model-call';
import { chaveDeOrcamentoDaInstalacao } from '@/lib/instalacao/comportamento';
import { logger } from '@/lib/logger';
import type { ChannelCapabilities } from '@/lib/channels/types';
import { formatoDaVozParaCanal, type FormatoDaVoz } from '@/lib/ai/voz/formato';
import type { MotivoDaVoz } from '@/lib/ai/voz/motivo';
import { lerPedidoDeAudio } from './pedido-de-audio';
import { z } from 'zod';

export type VozQuando = 'nunca' | 'espelhar' | 'sempre' | 'quando_pede' | 'agente_decide';

export interface ResolverVozDoTurnoInput {
  pool: pg.Pool;
  tenantId: string;
  vozEnabled: boolean;
  vozQuando: VozQuando;
  /**
   * O que o canal da conversa faz com áudio — e daí o FORMATO da síntese: mp3
   * para quem converte, ogg/opus para o canal oficial, que exige opus e não
   * converte (`lib/ai/voz/formato.ts`). Até 02/11/2026 o `opus-only` respondia
   * sempre em texto; a ElevenLabs sintetiza em opus, então ele também fala.
   * `none` (redes sociais) responde sempre em texto: o canal recusa o áudio.
   */
  voiceNote: ChannelCapabilities['voiceNote'];
  /** `messages.type` da mensagem inbound que disparou o turno — `null` quando não há (ex.: follow-up proativo). */
  inboundType: string | null;
  /**
   * O TEXTO do turno (#4345) — o que o cliente escreveu, já composto por
   * `corpoDaMensagem` (num áudio, a transcrição; sem transcrição, o marcador
   * `[audio]`). Mantido para quem tem UM texto só; a decisão multi-turno lê
   * `inboundTexts`.
   */
  inboundText?: string | null;
  /**
   * Os textos do cliente na CONVERSA (#4345), do mais antigo ao mais recente,
   * como `textosDoClienteNoHistorico` devolve — o pedido de áudio feito duas
   * mensagens atrás continua valendo. Ausente, cai em `[inboundText]`; sem
   * nenhum dos dois, o turno só pode espelhar o canal.
   */
  inboundTexts?: readonly (string | null | undefined)[];
  /**
   * A voz PRÓPRIA deste agente (`ai_agents.config.voz_voice_id`, #4228) — a
   * escolha que a tela do agente grava. `null`/ausente = herda a voz da
   * organização (`organizations.settings.voz.voice_id`), que é o comportamento
   * de antes desta fatia, byte a byte.
   */
  vozVoiceId?: string | null;
  /**
   * Config do ambiente desta instalação — a MESMA `deps.llmCfg` que o turno
   * já usa para o `runModelCall` de chat. Precisa vir do chamador, não `{}`
   * local: é dela que o kill switch `AI_BUDGET_ENFORCEMENT` (`budgetEnforcement`)
   * chega aqui — sem ele, o gate de orçamento da voz nunca saberia que o
   * operador afrouxou o teto.
   */
  cfg: LlmEdgeConfig;
  /** Para a linha de `llm_calls` ficar tão rica quanto a de um turno de chat recusado por orçamento. */
  leadId?: string | null;
  jobId?: string | null;
  agentId?: string | null;
}

export interface VozResolvidaDoTurno {
  apiKey: string;
  voiceId: string;
  modelId?: string;
  /** O formato que ESTE canal entrega como nota de voz. */
  formato: FormatoDaVoz;
  /**
   * `true` SÓ no modo `agente_decide` (#4228): a voz está pronta, mas a fala
   * ainda não foi decidida — quem escolhe é o `send_message` (`falar: true`).
   * Ausente nos outros modos, e é o que mantém a resolução deles byte a byte
   * (inclusive as comparações exatas dos testes, que não ganham chave nova).
   */
  agenteDecide?: true;
}

/** `organizations.settings->'voz'` — mesmo padrão jsonb de `settings->'llm'`. */
interface VozSettings {
  voice_id?: string;
  model_id?: string;
}

/**
 * "O agente fala NESTE turno?" — os quatro comportamentos de `voz_quando`.
 *
 * `'quando_pede'` (#4345) é o espelho MAIS a leitura da conversa: fala quando o
 * cliente mandou áudio (como `'espelhar'`) OU quando pediu áudio por escrito /
 * avisou que não consegue ler — na mensagem atual OU em qualquer uma das últimas
 * que o turno carregou. Quem pediu texto vence o espelho — inclusive quando a
 * correção veio depois do pedido.
 */
function deveFalar(
  vozQuando: VozQuando,
  inboundType: string | null,
  inboundTexts: readonly (string | null | undefined)[],
): boolean {
  if (vozQuando === 'nunca') return false;
  if (vozQuando === 'sempre') return true;
  // 'agente_decide' (#4228): a voz fica PRONTA no turno — credencial, voz e
  // orçamento resolvidos —, mas quem decide se ESTE envio sai em áudio é o
  // `send_message` (`falar: true`), com o áudio do cliente ainda espelhado.
  // Resolver aqui é o que dá ao modelo a opção de falar; sem isto o turno
  // começado em texto nunca teria voz para escolher.
  if (vozQuando === 'agente_decide') return true;
  if (vozQuando === 'quando_pede') {
    // A CONVERSA, não a mensagem: o pedido feito duas mensagens atrás continua
    // valendo, e um "prefiro texto" posterior derruba (lerPedidoDeAudio).
    const pedido = lerPedidoDeAudio(inboundTexts);
    if (pedido === 'texto') return false;
    return pedido === 'audio' || inboundType === 'audio';
  }
  // 'espelhar': só quando o CLIENTE mandou áudio nesta mensagem.
  return inboundType === 'audio';
}

/**
 * O BLOCO QUE AVISA O MODELO DE QUE A RESPOSTA VAI SER OUVIDA.
 *
 * A síntese não reescreve nada: `textoFalavel` só tira emoji, markdown e
 * símbolo do texto que o modelo escreveu. Se o modelo não sabe que vai ser
 * ouvido, escreve para a TELA — e o que se lê de relance cansa no ouvido.
 * Medido numa instalação real (03/11/2026, número oficial): a resposta a um áudio de
 * cliente saiu numa nota de 35 segundos, com lista ("funil, follow-up, agente
 * de IA…") e sigla ("API oficial da Meta"). Uma nota confortável fica entre 15 e
 * 25 segundos — ~300 caracteres de fala.
 *
 * Só entra quando a voz JÁ foi resolvida para este turno (`null` = o turno sai em
 * texto e nada muda). Link e texto longo seguem caindo para texto em
 * `textoParaFalar`: o bloco pede o curto, a régua de lá continua sendo a garantia.
 */
export const BLOCO_DA_RESPOSTA_FALADA =
  '## Esta resposta vai sair como NOTA DE VOZ\n' +
  'O cliente vai OUVIR o que você mandar com send_message: a voz é gerada a partir do seu texto. ' +
  'Escreva para ser ouvido, no idioma da conversa:\n' +
  '- curto: no máximo uns 20 segundos de fala (cerca de 300 caracteres);\n' +
  '- uma ideia por vez, com frases simples, como num áudio de WhatsApp;\n' +
  '- sem listas, tópicos, emojis, siglas nem símbolos; números e preços escritos como se falam;\n' +
  '- se fizer sentido, termine com UMA pergunta.\n' +
  'Link, endereço longo ou dado para copiar não cabem em áudio: se precisar mandar, mande por escrito.';

/**
 * O campo que o modo `agente_decide` (#4228) acrescenta ao `send_message` — e SÓ
 * ele: fora desse modo o campo não vai ao modelo, e o prefixo de todo outro
 * agente fica do tamanho de sempre (mesmo padrão do `CAMPO_ENCERRA_TURNO`).
 */
export const CAMPO_FALAR = {
  falar: z
    .boolean()
    .optional()
    .describe(
      'true envia ESTA resposta como nota de voz (fale em explicação do produto, resposta a quem ' +
        'mandou áudio, acolhimento depois de uma objeção); sem o campo ou false, a resposta sai em ' +
        'texto (o certo para link, número para copiar, saudação ou confirmação curta).',
    ),
};

/** O BLOCO DO MODO `agente_decide` (#4228) — a escolha é do modelo, por envio.
 *
 * Aqui a voz do turno está resolvida, mas a resposta PADRÃO é texto: o bloco
 * não pode prometer nota de voz (como `BLOCO_DA_RESPOSTA_FALADA` faz nos modos
 * em que a fala já está decidida). Ele ensina o campo `falar` do
 * `send_message` e repete os casos do produto: fala em explicação, acolhimento
 * e resposta a áudio; não fala em link, número para copiar, saudação ou
 * confirmação curta. A régua de `textoParaFalar` e o orçamento continuam
 * valendo — o bloco pede o formato, não afrouxa freio nenhum.
 */
export const BLOCO_DO_AGENTE_DECIDE =
  '## Você decide se esta resposta sai como NOTA DE VOZ\n' +
  'O cliente pode OUVIR o que você mandar com send_message. Para esta resposta sair como nota de voz, ' +
  'chame a ferramenta com `falar: true`; sem esse campo (ou com `falar: false`), ela sai em texto.\n' +
  'Fale quando a explicação render mais ouvida: explicação do produto, resposta a quem mandou áudio, ' +
  'acolhimento depois de uma objeção.\n' +
  'Não fale em link, número para copiar, saudação ou confirmação curta — isso se lê melhor.\n' +
  'Ao falar, escreva para ser ouvido, no idioma da conversa: no máximo uns 20 segundos de fala ' +
  '(cerca de 300 caracteres), uma ideia por vez, sem listas, tópicos, emojis, siglas nem símbolos; ' +
  'números e preços escritos como se falam.';

/** O bloco do sistema, ou `null` quando este turno sai em texto.
 *
 * No `agente_decide` a fala ainda não está decidida, então o bloco é o que
 * ensina a escolha; nos demais a resposta já vai ser ouvida e vale o bloco de
 * sempre — byte a byte.
 */
export function blocoDaRespostaFalada(voz: VozResolvidaDoTurno | null): string | null {
  if (!voz) return null;
  return voz.agenteDecide === true ? BLOCO_DO_AGENTE_DECIDE : BLOCO_DA_RESPOSTA_FALADA;
}

/**
 * "ESTE ENVIO sai em áudio?" — a decisão que o modo `agente_decide` (#4228)
 * acrescenta ao turno.
 *
 * Nos outros modos a resposta é a do turno: se `resolverVozDoTurno` devolveu
 * voz, todo `send_message` fala (e o texto que não cabe em áudio já cai para
 * bolhas em `textoParaFalar`). No modo novo, a voz resolvida é só a
 * DISPONIBILIDADE: o modelo pede a nota com `falar: true`, e o áudio do
 * cliente continua sendo espelhado sem pedido — a mesma garantia do
 * `espelhar`. `falar: false` e o campo ausente são texto.
 */
export function deveFalarNesteEnvio(
  voz: VozResolvidaDoTurno | null,
  vozQuando: VozQuando,
  inboundType: string | null,
  falarDoModelo?: boolean,
): boolean {
  if (voz === null) return false;
  if (vozQuando !== 'agente_decide') return true;
  if (inboundType === 'audio') return true;
  return falarDoModelo === true;
}

export function motivoDaNota(vozQuando: VozQuando, inboundType: string | null): MotivoDaVoz {
  if (vozQuando === 'sempre') return 'sempre';
  if (inboundType === 'audio') return 'espelho';
  if (vozQuando === 'quando_pede') return 'pedido_do_cliente';
  if (vozQuando === 'agente_decide') return 'escolha_do_agente';
  return 'espelho';
}

const ESCOLHA_DO_AGENTE: MotivoDaVoz = 'escolha_do_agente';

export interface TetoDeNotasDoAgente {
  cabe(): Promise<boolean>;
  registrar(): void;
}

export function criarTetoDeNotasDoAgente(input: {
  pool: pg.Pool;
  tenantId: string;
  conversationId: string;
  maximo: number | null;
}): TetoDeNotasDoAgente {
  let antesDoTurno: number | null = null;
  let nesteTurno = 0;
  return {
    async cabe() {
      if (input.maximo === null) return true;
      try {
        if (antesDoTurno === null) {
          const { rows } = await input.pool.query<{ total: number }>(
            `select count(*)::int as total
               from llm_calls c
               join job_queue j on j.id = c.job_id and j.organization_id = c.organization_id
              where c.organization_id = $1
                and j.payload #>> '{service_boundary,conversation_id}' = $2
                and c.purpose = 'sintese_de_voz'
                and c.motivo_da_voz = $3
                and c.created_at > now() - interval '24 hours'`,
            [input.tenantId, input.conversationId, ESCOLHA_DO_AGENTE],
          );
          antesDoTurno = rows[0]?.total ?? 0;
        }
        return antesDoTurno + nesteTurno < input.maximo;
      } catch (err) {
        logger.warn('[voz-do-turno] não consegui contar as notas de voz da conversa — respondendo em texto', {
          organization_id: input.tenantId,
          conversation_id: input.conversationId,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },
    registrar() {
      nesteTurno += 1;
    },
  };
}

export async function resolverVozDoTurno(
  input: ResolverVozDoTurnoInput,
): Promise<VozResolvidaDoTurno | null> {
  if (!input.vozEnabled) return null;
  // O canal da conversa não entrega nota de voz nossa (Instagram/Facebook): o
  // turno sai em texto ANTES de qualquer custo — sem ler a voz, sem consumir
  // orçamento, sem pedir à ElevenLabs um áudio que o canal recusaria.
  const formato = formatoDaVozParaCanal(input.voiceNote);
  if (formato === null) return null;
  const textosDaConversa =
    input.inboundTexts ?? (input.inboundText === undefined ? [] : [input.inboundText]);
  if (!deveFalar(input.vozQuando, input.inboundType, textosDaConversa)) return null;

  try {
    const { rows } = await input.pool.query<{ settings: Record<string, unknown> | null }>(
      'select settings from organizations where id = $1',
      [input.tenantId],
    );
    const voz = (rows[0]?.settings?.voz ?? {}) as VozSettings;
    // A voz do AGENTE vence a da organização; sem ela, cai na da organização —
    // exatamente o valor que esta função devolvia antes de existir voz por
    // agente. `trim()` porque um id só com espaço viraria 404 na ElevenLabs e
    // calaria o turno, quando a resposta certa é herdar.
    const vozDoAgente = typeof input.vozVoiceId === "string" ? input.vozVoiceId.trim() : "";
    const voiceId = vozDoAgente !== "" ? vozDoAgente : voz.voice_id;
    if (!voiceId) {
      // Ninguém escolheu uma voz ainda (não há tela — Fase 7). `voz_enabled`
      // só chega a `true` hoje por quem edita o banco direto, e essa pessoa
      // também não configurou `settings.voz` — não é falha, é "faltou o
      // segundo passo". Loga para quem for depurar, não trava o turno.
      logger.warn('[voz-do-turno] voz_enabled sem voice_id (nem do agente, nem da organização) — respondendo em texto', {
        organization_id: input.tenantId,
      });
      return null;
    }

    const elevenlabs = await resolveOrgLlmConfig(input.pool, input.cfg, input.tenantId, {
      provider: 'elevenlabs',
    });

    const modelId = voz.model_id ?? 'eleven_multilingual_v2';
    const orcamentoInput: RastroDaChamada = {
      tenantId: input.tenantId,
      leadId: input.leadId ?? null,
      jobId: input.jobId ?? null,
      agentId: input.agentId ?? null,
    };
    // ═══ O MESMO TETO QUE O CHAT JÁ RESPEITA ═══
    //
    // Achado na revisão de código: sem isto, uma organização que esgota o
    // orçamento vê o CHAT parar (LlmBudgetExceededError, aviso crítico na
    // Central) enquanto a VOZ continuava chamando o ElevenLabs sem parar e
    // sem avisar — contradizendo a própria promessa do recurso ("entra no
    // mesmo orçamento mensal"). `aplicarOrcamento` já abre o aviso crítico
    // (ou o de 80%) sozinha; aqui só falta decidir o que fazer com o erro.
    await aplicarOrcamento({
      db: input.pool,
      organizationId: input.tenantId,
      orcamentoDaConfig: elevenlabs.orcamento,
      orcamentoIndisponivelPorque: elevenlabs.orcamentoIndisponivelPorque,
      // A tela de admin (comportamento da instalação) vence o env, como no chat.
      chave: chaveDeOrcamentoDaInstalacao(input.cfg.budgetEnforcement ?? 'on'),
      // O teto do plano só vincula a chave da INSTALAÇÃO — mesmo critério do chat.
      origemDaChave: elevenlabs.origemDaChave,
      purpose: 'sintese_de_voz',
      provider: 'elevenlabs',
      model: modelId,
      // O modelo da voz é escolhido no agente (não é fixo do produto): fica do lado cobrado da
      // régua do plano. Hoje a ElevenLabs só roda com a chave da empresa, e a régua nem é lida.
      origem: 'agente_publicado',
      input: orcamentoInput,
    });

    return {
      apiKey: elevenlabs.apiKey,
      voiceId,
      modelId,
      formato,
      // A marca do modo novo. Ausente nos outros: nada muda no objeto que já
      // era devolvido (e que os testes comparam por igualdade).
      ...(input.vozQuando === 'agente_decide' ? { agenteDecide: true as const } : {}),
    };
  } catch (err) {
    if (err instanceof LlmBudgetExceededError) {
      // O aviso crítico já abriu na Central (dentro de `aplicarOrcamento`) —
      // aqui só cai para texto, como qualquer outra razão de não falar.
      logger.warn('[voz-do-turno] orçamento de IA esgotado — respondendo em texto', {
        organization_id: input.tenantId,
      });
      return null;
    }
    // `LlmNotConfiguredError` (sem credencial) e qualquer falha de rede caem
    // aqui igual — a resposta para o chamador é a MESMA: fale em texto agora.
    logger.warn('[voz-do-turno] não consegui resolver voz para este turno — respondendo em texto', {
      organization_id: input.tenantId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
