import { guardServiceTools } from "@/lib/atendimento/fronteira-server";
/**
 * SEAM ÚNICO de chamada de modelo: TODA chamada de LLM do harness passa por
 * runModelCall — agente, classificadores auxiliares e compaction usam esta MESMA
 * função (nenhum call site instancia provider).
 *
 * Por chamada: resolve a config da org no DB (BYOK em ai_provider_credentials +
 * knobs em organizations.settings->'llm'; troca de modelo/provider = UPDATE na
 * config, vale no run seguinte, sem restart) → checa o budget mensal ANTES de
 * sair byte para o provider → generateText do AI SDK → grava usage/custo em
 * llm_calls. A chave da org nunca entra em prompt, tool result ou log — ela só
 * cruza a fronteira na instância do provider.
 *
 * Shape do usage: `LanguageModelUsage` (node_modules/ai/dist/index.d.ts):
 * inputTokens/outputTokens totais + inputTokenDetails.{cacheReadTokens,
 * cacheWriteTokens}. Validado no ai@7 via scripts/smoke-llm.sh (modelo real) —
 * upgrade de major re-valida esses paths pelo mesmo gate (regra dura 16).
 */
import { createHash } from 'node:crypto';

import { generateText, stepCountIs, streamText, type ModelMessage, type StopCondition, type ToolSet } from 'ai';
import type pg from 'pg';
import { z } from 'zod';

import { PROVEDOR_POR_ASSINATURA } from '@/lib/ai/pontos/provedores';
import { chamarComRetryUnicoEm401 } from '@/lib/ai/pontos/renovacao-da-assinatura';
import { avisarIaFora, fecharAvisoDaIaForaPelaChamada, sincronizarAvisoDaAssinatura } from '@/lib/ai/credenciais/aviso-da-assinatura';
import { renovarAssinaturaNoTurno, lerLoginCodex } from '@/lib/ai/credenciais/login-codex';
import { createAdminClient } from '@/lib/supabase/admin';
import { PONTO_POR_ID } from '@/lib/ai/pontos/registro';
import { traduzir } from '@/lib/i18n/dicionario';
import { preencher } from '@/lib/i18n/idioma-do-aviso';
import { IDIOMA_PADRAO, type Idioma } from '@/lib/i18n/idiomas';
import { fatosDaOrganizacao } from '../../agent/fatos-da-organizacao';
// O par (provedor, modelo) é a mesma régua em TODOS os caminhos de execução:
// este seam, a resolução dos pontos, a mídia, o embedding e o runtime do agente
// importam daqui — não cada um a sua (issue #2377).
import { ParProvedorModeloInvalidoError, validarParProvedorModelo } from '@/lib/ai/par-provedor-modelo';
import { decidirQuedaDoProvedor, decidirQuedaDoModeloDeReserva, type MotivoDaQueda } from '@/lib/ai/pontos/reserva-da-assinatura';
import { scrubMessage } from '@/lib/sentry/scrub';
import { identificarConteudoBloqueado } from './conteudo-bloqueado';
import {
  LlmBudgetExceededError,
  LlmEnderecoExigeChaveDaEmpresaError,
  LlmTetoDoAtendimentoError,
  LlmModeloForaDoPlanoError,
  limitarMensagemDoProvedor,
  normalizarErroDoProvedor,
  redigirSegredoDoProvedor,
} from './erro-do-provedor';

import type { Logger } from '../../obs/logger';
import { ehPontoDoAssistente } from '@/lib/assistente-gerencial/pontos';
import { carregarBinding, decidirParaOSeam, marcarEconomicoQueFalhou } from './binding-do-ponto';
import type { DecisaoDeBinding, OrigemDaEscolha } from '@/lib/ai/pontos/resolver';
import type { OrigemDaTranscricao } from '@/lib/messaging/media/escada-de-transcricao';
import { avisarModeloForaDoPlano, modeloDoPlanoNaExecucao, RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE } from '@/lib/ai/modelos-do-plano/regra';
import {
  resolveOrgLlmConfig,
  temChaveDeReserva,
  type LlmEdgeConfig,
  type OrcamentoDaOrg,
  type OrgLlmConfig,
  type OrigemDaChaveLlm,
} from './credentials';
// A MESMA lista de frases de "sem saldo" da fila (#5873): a reserva troca de
// credencial, a fila espera a recarga, e as duas têm de reconhecer o MESMO texto.
import { provedorSemSaldo } from '@/lib/agent-engine/queue/espera-de-saldo';
import {
  corpoDoAvisoDeGasto,
  corpoDoBloqueio,
  corpoDoTetoDoPlano,
  decidirOrcamento,
  decidirTetoDoPlano,
  lerTetoDoPlano,
  MOTIVO_TETO_DO_PLANO,
  tituloDoAvisoDeGasto,
  tituloDoBloqueio,
  tituloDoTetoDoPlano,
  normalizarModoDeOrcamento,
  LIMIAR_PADRAO_PCT,
  SQL_ORCAMENTO,
  type ChaveDeOrcamento,
} from './orcamento';
import {
  corpoComoObjeto,
  custoInformadoPeloOpenRouter,
  custoPorPassosComDegrauDoHaiku,
  custoPorPassosComFaixaLonga,
  costCents,
  gravacaoDeUmaHora,
} from './pricing';
import { custoDoModeloForaDoMotor } from './pricing-do-catalogo';
import { decidirCustoDaChamada, haUsoMedido } from './custo-da-chamada';
import { chaveDeOrcamentoDaInstalacao } from '../../../instalacao/comportamento';
import { cobrancaLigadaComMemo } from '../../../instalacao/modulos';
import { createDefaultRegistry, ehOpenRouterOficial, type ProviderRegistry } from './providers';
import { buildStablePrefix } from './stable-prefix';
import { semBlocosDeTextoVazios } from './blocos-de-texto-vazios';
import { chamadaPeloNomeDoCatalogo } from './chamada-pelo-nome-do-catalogo';
import { medirComposicao } from './composicao';
import {
  degrauDoEnderecoProprio,
  prazoLegivel,
  RECUSA_A_PARTIR_DE,
} from './prazo-do-endereco-proprio';

// Call sites FORA da camada importam os tipos daqui — nunca de 'ai' direto
// (o seam é a única porta). `tool` idem: é como o agente define ToolSet sem
// tocar no SDK.
export { tool } from 'ai';
export type { ModelMessage, ToolSet } from 'ai';
export type { LlmEdgeConfig } from './credentials';
export { llmEdgeConfigFromEnv, LlmNotConfiguredError } from './credentials';

export { LlmBudgetExceededError, LlmEnderecoExigeChaveDaEmpresaError, LlmModeloForaDoPlanoError } from './erro-do-provedor';

/**
 * A ASSINATURA FALHOU E NÃO HÁ PARA ONDE CAIR (#3371) — a conversa vai para uma
 * pessoa.
 *
 * `decidirQuedaDaAssinatura` devolve `passar_para_humano` desde o #3374, mas
 * ninguém respondia: `run-model-call` só agia em `tentar_reserva` e relançava o
 * resto, e o worker descartava o job. Do lado de fora, no WhatsApp, isso é uma
 * pessoa que escreveu e não recebeu resposta — nem da IA, nem de gente: foi o
 * que aconteceu em 23/10/2026, quando o limite da assinatura chegou como HTTP
 * 400 e o agente ficou calado por ~30 minutos.
 *
 * O erro carrega o MOTIVO (o vocabulário de `MotivoDaQueda`), e o turno lê esse
 * motivo para escrever a linha da passagem. A mensagem do erro é fixa e não
 * carrega o corpo do provedor: ela vai para o log da fila.
 */
export class LlmAssinaturaSemReservaError extends Error {
  override readonly name = "llm_assinatura_sem_reserva";
  /**
   * A falha ORIGINAL, para quem quiser ver status e corpo. NUNCA entra na
   * mensagem deste erro: `cancelJob` grava `error.message` e a tela de
   * Execuções já registrou o corpo no `llm_calls` do próprio turno.
   */
  readonly falhaOriginal: unknown;

  constructor(
    readonly motivo: MotivoDaQueda,
    falhaOriginal: unknown,
  ) {
    super(`assinatura sem chave de reserva — ${motivo}; a conversa vai para atendimento humano`);
    this.falhaOriginal = falhaOriginal;
  }
}

/** Provider da config sem entrada no registry — erro de config, nunca fallback. */
export class LlmProviderUnknownError extends Error {
  override readonly name = 'llm_provider_unknown';
  constructor(provider: string) {
    super(`provider LLM desconhecido na config da org: ${provider}`);
  }
}

/** Modelo pedido fora de enabled_models da org. */
export class LlmModelNotEnabledError extends Error {
  override readonly name = 'llm_model_not_enabled';
  constructor(model: string) {
    super(`modelo não habilitado para a org (enabled_models): ${model}`);
  }
}

/**
 * O título do aviso na Central. Constante exportada porque é também a chave de
 * dedup: o aviso usa `kind='other'` sem referência (ver `recusarEndereco…`).
 */
export const TITULO_ENDERECO_SEM_CHAVE_DA_EMPRESA =
  'A IA recusou usar o endereço próprio desta empresa sem a chave dela';

/**
 * O título da fase de AVISO — antes do prazo, a chamada SEGUE, e dizer
 * "recusou" seria falso na tela de quem administra. Título diferente também
 * separa a dedup: o aviso do prazo e a recusa de depois são dois itens, e é
 * assim que a Central conta a história em vez de sobrescrevê-la.
 */
export const TITULO_ENDERECO_SEM_CHAVE_PRAZO =
  `A IA vai deixar de usar o endereço próprio desta empresa sem a chave dela em ${prazoLegivel()}`;

/**
 * Os dois títulos no idioma da ORGANIZAÇÃO — a Central mostra o item como foi
 * gravado. `pt-BR` devolve as constantes acima, byte a byte; a dedup por título
 * continua estável porque o idioma de uma organização não muda entre chamadas.
 */
function tituloDoEnderecoSemChave(degrau: 'avisa' | 'recusa', idioma: Idioma): string {
  return degrau === 'recusa'
    ? traduzir('A IA recusou usar o endereço próprio desta empresa sem a chave dela', idioma)
    : preencher(traduzir('A IA vai deixar de usar o endereço próprio desta empresa sem a chave dela em {data}', idioma), {
        data: prazoLegivel(),
      });
}

/**
 * O idioma da organização para os itens que o gate grava, com memo curto: o
 * statement do orçamento recebe título e corpo do aviso por parâmetro em TODA
 * chamada com orçamento ligado, e uma leitura a mais por chamada de IA seria
 * custo sem motivo. Nunca lança (`fatosDaOrganizacao` cai em `pt-BR`).
 */
const MEMO_DO_IDIOMA_MS = 60_000;
const memoDoIdioma = new Map<string, { idioma: Idioma; ate: number }>();
async function idiomaDoGate(db: pg.Pool, organizationId: string): Promise<Idioma> {
  const agora = Date.now();
  const guardado = memoDoIdioma.get(organizationId);
  if (guardado && guardado.ate > agora) return guardado.idioma;
  let idioma: Idioma = IDIOMA_PADRAO;
  try {
    idioma = (await fatosDaOrganizacao(db, organizationId)).idioma;
  } catch {
    idioma = IDIOMA_PADRAO;
  }
  memoDoIdioma.set(organizationId, { idioma, ate: agora + MEMO_DO_IDIOMA_MS });
  return idioma;
}

/** O corpo do aviso — só o HOST do endereço, nunca a URL inteira. */
export function corpoDoAvisoDeEnderecoSemChave(d: {
  purpose: string;
  provider: string;
  baseUrl: string;
  /** `avisa` antes do prazo (a chamada seguiu), `recusa` depois dele. */
  degrau: 'avisa' | 'recusa';
  /** O idioma da organização; `pt-BR` (o padrão) é o texto de antes, byte a byte. */
  idioma?: Idioma;
}): string {
  const idioma = d.idioma ?? IDIOMA_PADRAO;
  const ponto = PONTO_POR_ID.get(d.purpose)?.rotulo ?? d.purpose;
  // Só o host: uma URL pode carregar usuário e senha (`https://u:s@host`) ou um
  // token na query, e este corpo é lido por qualquer pessoa da equipe.
  let destino = traduzir('um endereço próprio', idioma);
  try {
    destino = preencher(traduzir('um endereço próprio ({host})', idioma), { host: new URL(d.baseUrl).host });
  } catch {
    // Endereço que nem é URL: o aviso segue sem o host, que é detalhe.
  }
  return (
    preencher(
      traduzir(
        'O ponto "{ponto}" está configurado em Agente de IA › Provedores para {destino}, mas esta empresa não tem chave de {provedor} cadastrada e validada. A chave de IA da instalação — a que paga a conta de todas as empresas deste servidor — não é enviada a um endereço escolhido por uma empresa.',
        idioma,
      ),
      { ponto, destino, provedor: d.provider },
    ) +
    ' ' +
    (d.degrau === 'recusa'
      ? traduzir(
          'A chamada foi recusada antes de sair. Enquanto isso não for corrigido, as chamadas desse ponto continuam recusadas; quando o ponto faz parte do atendimento, o agente deixa de responder aos clientes desta empresa.',
          idioma,
        )
      : preencher(
          traduzir(
            'A chamada SEGUIU desta vez, mas isso tem prazo: a partir de {data} ela passa a ser recusada, e quando o ponto faz parte do atendimento o agente deixa de responder aos clientes desta empresa. Corrija antes dessa data.',
            idioma,
          ),
          { data: prazoLegivel() },
        )) +
    ' ' +
    traduzir(
      'Para resolver: cadastre a chave da empresa em Agente de IA › Provedores, ou tire o endereço próprio para voltar ao provedor padrão da instalação.',
      idioma,
    )
  );
}

// Whitelist de params da org (jsonb livre no DB → só o que o seam entende passa).
const paramsSchema = z
  .object({
    temperature: z.number().optional(),
    topP: z.number().optional(),
    topK: z.number().int().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .passthrough();

/**
 * Teto de saída quando nem a organização (`settings.llm.params.maxOutputTokens`)
 * nem a chamada dizem um. Sem teto o pedido sai sem `max_tokens`, e o OpenRouter
 * reserva o MÁXIMO do modelo (64000 no Haiku 4.5) contra o saldo da chave: uma
 * chave com crédito para milhares de respostas curtas recusava todas com
 * "You requested up to 64000 tokens, but can only afford 7978" — medido em
 * produção. Uma resposta de WhatsApp com ferramentas cabe com folga em 4096.
 */
export const TETO_DE_SAIDA_PADRAO = 4096;

export function tetoDeSaida(daOrganizacao: number | undefined, daChamada: number | undefined): number {
  const base = daOrganizacao ?? TETO_DE_SAIDA_PADRAO;
  return daChamada === undefined ? base : Math.min(base, daChamada);
}

/**
 * O `maxOutputTokens` de `settings.llm.params`, para quem chama o provedor fora
 * deste seam (a visão de mídia). Quem sobe esse teto costuma ter um modelo de
 * raciocínio, em que o raciocínio conta no teto; ignorá-lo cortaria a resposta.
 * Valor com forma errada vale como ausente: aqui não há turno para recusar.
 */
export function tetoDeSaidaDaOrganizacao(params: Record<string, unknown>): number | undefined {
  const lido = paramsSchema.shape.maxOutputTokens.safeParse(params.maxOutputTokens);
  return lido.success ? lido.data : undefined;
}

/** Provedores em que `reasoning: 'none'` foi conferido contra a API real (#2904). */
export const PROVEDORES_COM_RACIOCINIO_NENHUM_MEDIDO: ReadonlySet<string> = new Set(['anthropic', 'openai']);

export interface RunModelCallInput {
  tenantId: string;
  leadId?: string | null;
  jobId?: string | null;
  variantId?: string | null;
  /**
   * De QUEM é esta execução — `ai_agents.id` do agente publicado que está no
   * turno. Vai para `llm_calls.agent_id`, a coluna que existia com FK e nunca
   * era escrita (medido em produção: 0 de 130 linhas de `agent_turn`).
   *
   * Sem ela a aba "Execuções" da tela do agente não tem como filtrar o que
   * mostrar — e era por isso que ela dizia "Nenhuma execução ainda" enquanto o
   * agente respondia. Opcional porque a maioria dos chamadores é auxiliar
   * (classificador, compaction, flywheel) e não pertence a um agente.
   */
  agentId?: string | null;
  /**
   * O run de PRÉVIA (`ai_agent_runs.id`) que causou esta chamada (#4426).
   *
   * Nulo em toda execução real — o turno de verdade é chaveado por `job_id`. Na
   * prévia é o único elo entre a linha de `llm_calls` (custo, tokens, latência,
   * o que a aba "Execuções" lê) e o `ai_agent_runs` que guarda a pergunta e a
   * resposta do teste. Sem ele, a aba teria de adivinhar por horário qual run
   * gerou qual chamada — e dois testes simultâneos do mesmo agente trocariam o
   * texto entre si.
   */
  previewRunId?: string | null;
  /** atribuição de custo: 'agent_turn' (default) | 'classifier' | 'compaction' | 'connection_test' */
  purpose?: string;
  system?: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  /**
   * Override do modelo default da org — é como classificador/compaction usam um
   * modelo pequeno pela MESMA camada. Sujeito a enabled_models quando a lista
   * não é vazia. NUNCA um id hardcoded: o valor vem de config de quem chama.
   */
  model?: string;
  /**
   * Teto do loop de tool-calls do generateText (vira stopWhen: stepCountIs). Sem
   * ele o SDK para no 1º step (default stepCountIs(1)) — tools executam mas o
   * modelo não vê o resultado. Quem chama passa o knob (ex.: AGENT_MAX_STEPS do
   * agente), nunca constante.
   */
  maxSteps?: number;
  /**
   * Encerra o loop quando o predicado for verdadeiro ao fim de uma etapa (além
   * do teto de `maxSteps`). É predicado, e não nome de tool, de propósito: o
   * rascunho assistido para quando há resposta ACEITA, não quando o modelo
   * chamou `send_message` — um envio vetado devolve o erro ao modelo para ele
   * reescrever na etapa seguinte, e parar ali entregava rascunho vazio.
   *
   * Recebe os `steps` do SDK: a parada depois do envio final declarado
   * (`agent/parada-apos-envio.ts`) lê o resultado e o argumento de cada envio.
   */
  pararQuando?: StopCondition<ToolSet>;
  /**
   * O custo máximo do ATENDIMENTO, em centavos de dólar: o que o job (ou a
   * prévia) já gravou em `llm_calls` mais o que esta chamada vai gastando. É
   * conferido antes de sair byte e depois de cada etapa do laço. Modelo sem
   * preço conhecido não conta — sem número não há o que comparar.
   *
   * Ao parar, `jaRespondeu` decide o desfecho: `true` devolve o resultado com
   * `cortadaPeloTeto`; `false` lança `LlmTetoDoAtendimentoError`, e a escolta do
   * turno passa a conversa para uma pessoa.
   */
  tetoDeCusto?: { centavos: number; jaRespondeu: StopCondition<ToolSet> };
  /** Teto por chamada auxiliar; nunca aumenta o limite configurado pela organização. */
  maxOutputTokens?: number;
  /**
   * Amostragem pedida NESTA chamada — vence `settings.llm.params.temperature`
   * da organização, e só para baixo da decisão dela no que importa aqui: quem
   * pede 0 quer o MESMO veredito para a MESMA entrada.
   *
   * Existe por causa do classificador de promessa (#4665): a temperatura da
   * org é knob de redação e vale para o turno; uma classificação binária que
   * varia entre duas execuções do mesmo texto veta numa e aprova na outra, e o
   * agente não tem como saber o que mudou. Ausente = padrão da org, como antes.
   *
   * O provedor que não aceita amostragem continua descartando o campo (quem
   * tira é o registry, por modelo) — aqui ele só deixa de ser sempre o da org.
   */
  temperature?: number;
  /**
   * Raciocínio pedido NESTA chamada, na opção portátil do AI SDK (`reasoning`).
   * Cada provedor traduz para o seu campo — a Anthropic desliga o `thinking` (ou
   * baixa o esforço no modelo que não deixa desligar), a OpenAI manda
   * `reasoning.effort` — então quem chama não nomeia provedor.
   *
   * `'none'` é de quem devolve uma palavra (as classificações): o modelo que
   * pensa antes dela cobra a espera do cliente e os tokens sem ganho. Ausente =
   * o padrão do modelo, como sempre foi.
   */
  reasoning?: 'none';
  /** Cancelamento propagado pelo chamador; a falha continua registrada em llm_calls. */
  abortSignal?: AbortSignal;
  /**
   * Override de provider/credencial vindo da versão PUBLICADA do agente (Fase
   * 2B) — resolvido no seam, nunca no call site. Sem ele, config da org.
   */
  /**
   * O `model` acima é um knob de AMBIENTE (decisão de quem opera a instalação). Só quem leu o knob
   * marca; a ausência de `llmOverride` não diz nada, e um modelo escolhido pela empresa sem ela (o
   * do roteador) seria rotulado de ambiente e isento da régua do plano.
   */
  modeloDoAmbiente?: true;
  llmOverride?: import('./credentials').LlmResolveOverride;
  /**
   * Só o fechamento do turno: repete no modelo do agente depois de duas recusas
   * de formato no modelo do ponto (`fecharOTurno`, em `agent/abertura/checkpoint.ts`).
   * Passa por cima do binding do ponto, e por isso é recusada em qualquer outro
   * purpose ou sem o modelo e o override do agente.
   */
  reservaDeFormato?: true;
}

/**
 * A decisão da reserva de formato: o modelo, o provedor e a credencial do
 * agente — os mesmos três que a herança daria sem binding —, com origem própria
 * para Execuções mostrar POR QUE o binding não valeu nesta chamada.
 */
function decisaoDaReservaDeFormato(
  input: RunModelCallInput,
  purpose: string,
  padrao: { provider: string },
): DecisaoDeBinding {
  if (purpose !== 'checkpoint' || input.llmOverride === undefined || input.model === undefined) {
    throw new Error('reservaDeFormato só existe para o fechamento do turno, com o modelo e o override do agente');
  }
  return {
    provider: input.llmOverride.provider ?? padrao.provider,
    modelId: input.model,
    credentialId: input.llmOverride.credentialId ?? null,
    baseUrl: null,
    origem: 'reserva_de_formato',
    avisos: [],
  };
}

export interface RunModelCallDeps {
  registry?: ProviderRegistry;
  log?: Logger;
  /**
   * O relógio, injetável por causa do degrau de `./prazo-do-endereco-proprio`:
   * sem ele a virada do prazo nunca é exercitada em teste e o dia do corte vira
   * surpresa em produção.
   */
  agora?: Date;
  /**
   * A espera entre as espiadas da renovação EM CURSO (#4361). Injetável pelo
   * mesmo motivo do `agora`: sem isto, o teste do `em_curso` custaria segundos
   * reais por espiada. O default é o timer; o teste entrega um no-op.
   */
  dormir?: (ms: number) => Promise<void>;
}

/**
 * O subconjunto do `GenerateTextResult` que o motor deste seam CONSUME — e a
 * régua que o ramo da assinatura tem de satisfazer campo a campo.
 *
 * Existe por causa do defeito da #2657: o ramo da assinatura monta à mão um
 * objeto com cara de resultado de generateText (o SIWC exige streamText), e o
 * cast duplo do SDK escondia do compilador o campo responseMessages que
 * faltava — o motor lê esse campo em `inbound-turn.ts` e o turno quebrava com
 * `TypeError: e is not iterable` logo depois de a resposta já ter saído. Com o
 * `satisfies` aqui, tirar (ou jamais adicionar) qualquer campo que o motor lê
 * vira erro de tipo NA HORA, não um turno mudo em produção.
 */
export type ResultadoDoModeloDoSeam = Pick<
  Awaited<ReturnType<typeof generateText>>,
  'text' | 'usage' | 'response' | 'responseMessages' | 'steps' | 'toolCalls' | 'finishReason'
>;

/**
 * O `usage` cru do provedor em cada passo do laço de ferramentas — é onde mora a
 * divisão da gravação de cache por TTL. Sem passos (resposta de um passo só),
 * vale o `usage` do resultado.
 */
export function usosCrusDosPassos(result: { usage: { raw?: unknown }; steps?: ReadonlyArray<{ usage?: { raw?: unknown } }> }): unknown[] {
  const dosPassos = (result.steps ?? []).map((s) => s.usage?.raw).filter((r) => r !== undefined);
  return dosPassos.length > 0 ? dosPassos : [result.usage.raw];
}

/**
 * Texto do aviso de limiar. É PONTEIRO, não retrato: manda ver os números na
 * tela em vez de congelar um "80%" que envelhece no mesmo minuto em que o gasto
 * sobe. O statement do gate insere este item de dentro do banco, junto com a
 * leitura, e por isso os números do momento ainda não existem em JS quando o
 * texto é montado — a escolha do ponteiro transforma essa limitação em acerto.
 *
 * A cópia mora em `./orcamento` porque o caminho legado
 * (`workers/ai-response-worker.ts`) abre os MESMOS dois itens e não pode
 * importar este arquivo (ele arrastaria `pg` e o SDK para o bundle do Next).
 */

/** Só o que a linha de recusa em `llm_calls` grava — quem chama de fora do seam não tem mensagens. */
export type RastroDaChamada = Pick<
  RunModelCallInput,
  'tenantId' | 'leadId' | 'jobId' | 'variantId' | 'agentId' | 'previewRunId'
>;

/** O que o statement do gate devolve — uma ida ao banco, um snapshot. */
interface LinhaDoOrcamento {
  teto: number | string | null;
  modo: string | null;
  efetivo_em: Date | null;
  limiar_pct: number | string | null;
  /** `numeric` do Postgres chega como STRING no node-pg. Sempre coagir. */
  gasto: string | number | null;
  avisado_antes: boolean | null;
}

/**
 * O GATE — lê o estado, deixa `decidirOrcamento` decidir, e executa o veredito.
 *
 * ═══ POR QUE ELE NÃO DECIDE NADA POR CONTA PRÓPRIA ═══
 *
 * A regra inteira mora em `./orcamento.ts`, pura e testável sem banco. Aqui só
 * há I/O: uma query, um insert quando bloqueia, um log. As duas condições
 * repetidas abaixo (`modo === 'off'` e `chave === 'off'`) NÃO são uma segunda
 * cópia da regra — são um atalho de CUSTO, e o que as autoriza é que a função
 * pura devolve `seguir` para as duas sob qualquer outro valor de entrada. Essa
 * concordância é cobrada por teste; se alguém mudar a função e não o atalho, o
 * teste vermelhece antes do cliente.
 *
 * ═══ O CUSTO NO CAMINHO QUENTE ═══
 *
 * Com `enforcement_mode = 'off'` — 100% das organizações no dia do upgrade,
 * porque a coluna nasce assim por DEFAULT — o gate volta ANTES de qualquer
 * query. É estritamente menos trabalho que o `assertBudget` de antes, que ia ao
 * banco somar `llm_calls` sempre que o jsonb tivesse um número.
 *
 * ═══ FALHA ABERTA NA AÇÃO, ABERTA NA INFORMAÇÃO ═══
 *
 * Erro na leitura do orçamento NUNCA bloqueia: o cliente não pode perder o
 * agente porque uma query falhou. Mas a causa vai para o log, nomeada — a frase
 * tranquilizadora sozinha é o que faz um defeito viver meses.
 *
 * Ordem (spec da cobrança §5): chave de emergência → teto do PLANO → orçamento da org.
 */
/** O que o gate recebe do seam. */
export interface EntradaDoGate {
  db: pg.Pool;
  organizationId: string;
  /** Só para o atalho de custo. A decisão usa o snapshot de `SQL_ORCAMENTO`. */
  orcamentoDaConfig: OrcamentoDaOrg;
  orcamentoIndisponivelPorque: string | null;
  chave: ChaveDeOrcamento;
  /** De QUEM é a chave carregada — o teto do plano só vincula a da instalação. */
  origemDaChave: OrigemDaChaveLlm;
  purpose: string;
  provider: string;
  model: string;
  /**
   * De quem foi a ESCOLHA do modelo. União fechada: uma origem nova reprova no `tsc` até alguém
   * decidir se ela é do produto (isenta da régua do plano) ou da empresa (cobrada). `padrao` e
   * `binding` são as do worker de mídia (visão).
   */
  origem: OrigemDaEscolha | OrigemDaTranscricao | 'padrao';
  input: RastroDaChamada;
  log?: Logger;
  /** O relógio, injetável pelo prazo do modelo fora do plano. */
  agora?: Date;
  /**
   * A chamada pediu uma chave da EMPRESA (versão, binding ou override com credencial) e esta config
   * foi a carregada para esse pedido. Com `origemDaChave` da instalação, quer dizer que a escolhida
   * não serve: a régua do plano recusa sem prazo.
   */
  credencialPedida?: boolean;
}

/**
 * Exportado para o worker de mídia: a visão de imagem chama o provedor fora
 * deste seam (`workers/media-derive-worker.ts`) e precisa da MESMA recusa —
 * mesmo veredito, mesmo item na Central, mesma linha `orcamento_esgotado` em
 * `llm_calls`. Uma segunda cópia do gate seria uma segunda régua.
 */
export async function aplicarOrcamento(d: EntradaDoGate): Promise<void> {
  const comum = { organization_id: d.organizationId, purpose: d.purpose };
  const inicio = Date.now();

  // (1) A alavanca de emergência vem antes dos DOIS tetos. Decisão D-9 da
  // cobrança do revendedor: o interruptor único do dono da instalação desliga
  // também o teto do plano — é o bolso dele que os dois protegem.
  if (d.chave === 'off') {
    return;
  }

  // (2a) O MODELO DO PLANO: com a chave da instalação, só o que o plano inclui.
  await cobrarModeloDoPlano(d);

  // (2) O TETO DO PLANO, antes do orçamento da org: o `modo 'off'` dela não
  // desliga o que o dono da instalação vende. Só a chave da instalação consulta
  // (a chave própria é paga pela empresa). Consulta PRÓPRIA, e não pendurada em
  // `SQL_CONFIG_COM_ORCAMENTO`: o catch de lá troca para a query legada em
  // qualquer erro e desliga o orçamento de toda org — a função nova falhando
  // levaria junto o orçamento que já existe.
  // Com a cobrança desligada — a instalação de empresa única, quase todas —
  // o statement nem sai: a chave vem do memo de módulos (MEMO_DO_MODULO_MS).
  if (d.origemDaChave === 'chave_da_instalacao' && (await cobrancaLigadaComMemo(d.db))) {
    const plano = await lerTetoDoPlano(d.db, d.organizationId);
    if ('indisponivel' in plano) {
      d.log?.warn('llm: teto do plano não pôde ser lido — a chamada SEGUE sem ele', {
        ...comum,
        causa: plano.indisponivel,
      });
    } else if (
      decidirTetoDoPlano({
        tetoUsdCents: plano.tetoUsdCents,
        gastoUsdCents: plano.gastoUsdCents,
        origemDaChave: d.origemDaChave,
        purpose: d.purpose,
        chave: d.chave,
      }).acao === 'bloquear'
    ) {
      const idioma = await idiomaDoGate(d.db, d.organizationId);
      await recusarPorTeto(d, {
        refKind: 'plano',
        titulo: tituloDoTetoDoPlano(idioma),
        corpo: corpoDoTetoDoPlano(idioma),
        erro: new LlmBudgetExceededError(MOTIVO_TETO_DO_PLANO),
        gastoCents: plano.gastoUsdCents,
        tetoCents: plano.tetoUsdCents ?? 0,
        inicio,
      });
    }
  }

  // (3) O orçamento da ORGANIZAÇÃO — o de sempre.
  if (d.orcamentoIndisponivelPorque !== null) {
    d.log?.warn('llm: orçamento não pôde ser lido — a chamada SEGUE sem teto', {
      ...comum,
      causa: d.orcamentoIndisponivelPorque,
    });
    return;
  }
  if (d.orcamentoDaConfig.modo === 'off') {
    return;
  }

  // O aviso nasce DENTRO do statement (CTE `avisa`), então o texto vai pronto,
  // no idioma da organização: a Central mostra o item como foi gravado.
  const idioma = await idiomaDoGate(d.db, d.organizationId);
  let linha: LinhaDoOrcamento | undefined;
  try {
    const { rows } = await d.db.query<LinhaDoOrcamento>(SQL_ORCAMENTO, [
      d.organizationId,
      tituloDoAvisoDeGasto(idioma),
      corpoDoAvisoDeGasto(idioma),
    ]);
    linha = rows[0];
  } catch (err) {
    d.log?.warn('llm: consulta de orçamento falhou — a chamada SEGUE sem teto', {
      ...comum,
      ...normalizarErro(err),
    });
    return;
  }
  if (linha === undefined) {
    // `select` de CTEs escalares sempre devolve uma linha; zero linhas aqui é
    // um mundo que não deveria existir, e nele a resposta segue sendo a frouxa.
    d.log?.warn('llm: consulta de orçamento não devolveu linha — a chamada SEGUE', comum);
    return;
  }

  const gastoCents = Number(linha.gasto ?? 0);
  const tetoCents = Number(linha.teto ?? 0);
  const veredito = decidirOrcamento({
    modo: normalizarModoDeOrcamento(linha.modo),
    tetoCents,
    gastoCents,
    efetivoEm: linha.efetivo_em ?? null,
    agora: new Date(),
    purpose: d.purpose,
    chave: d.chave,
    limiarPct: Number(linha.limiar_pct ?? LIMIAR_PADRAO_PCT),
    avisadoNesteMes: linha.avisado_antes === true,
  });

  if (veredito.acao === 'seguir') {
    return;
  }
  if (veredito.acao === 'avisar_e_seguir') {
    // O item da Central já foi aberto pelo próprio statement (CTE `avisa`), no
    // mesmo snapshot que decidiu — aqui só sobra o log.
    d.log?.warn('llm: gasto de IA passou do aviso — a chamada SEGUE', {
      ...comum,
      porque: veredito.porque,
      gasto_cents: gastoCents,
      teto_cents: tetoCents,
    });
    return;
  }

  await recusarPorTeto(d, {
    refKind: 'ai_budget',
    titulo: tituloDoBloqueio(idioma),
    corpo: corpoDoBloqueio(gastoCents, tetoCents, idioma),
    erro: new LlmBudgetExceededError(),
    gastoCents,
    tetoCents,
    inicio,
  });
}

/**
 * A RÉGUA DO PLANO NA HORA DE RESPONDER. A escrita (publicar, testar, salvar em Provedores) já
 * conferia o modelo; aqui confere o que de fato vai sair, com a chave que de fato foi CARREGADA,
 * depois de toda queda (chave escolhida que não serve, reserva, assinatura).
 *
 * Roda antes do teto do plano e só com a chave da instalação e a cobrança ligada (sem ela, nem uma
 * consulta a mais). O interruptor de emergência (`chave === 'off'`) desliga junto, como o teto
 * (decisão D-9). Exportada para o desvio do econômico, que troca o modelo sem passar pelo gate.
 *
 * `avisar`: a chamada SEGUE e a Central ganha o aviso com a data. `recusar`: aviso, linha em
 * `llm_calls` e `LlmModeloForaDoPlanoError`, antes de qualquer byte. Leitura falha: SEGUE, com a
 * causa no log.
 */
export async function cobrarModeloDoPlano(d: EntradaDoGate): Promise<void> {
  if (d.chave === 'off' || d.origemDaChave !== 'chave_da_instalacao' || !(await cobrancaLigadaComMemo(d.db))) return;
  const comum = { organization_id: d.organizationId, purpose: d.purpose, provider: d.provider, model: d.model };
  const v = await modeloDoPlanoNaExecucao(createAdminClient(), {
    orgId: d.organizationId,
    provider: d.provider,
    model: d.model,
    origem: d.origem,
    agora: d.agora ?? new Date(),
    ...(d.credencialPedida === true ? { credencialPedida: true } : {}),
  });
  if (v.acao === 'seguir') {
    if (v.indisponivel) {
      d.log?.warn('llm: modelos do plano não puderam ser lidos — a chamada SEGUE sem a régua', { ...comum, causa: v.indisponivel });
    }
    return;
  }
  await avisarModeloForaDoPlano(createAdminClient(), {
    orgId: d.organizationId,
    purpose: d.purpose,
    provider: d.provider,
    modelo: v.modelo,
    degrau: v.acao,
    ...(d.log ? { log: d.log } : {}),
  });
  if (v.acao === 'avisar') {
    // A chamada vai acontecer: a linha dela é a normal, logo abaixo, não uma de falha.
    d.log?.warn('llm: modelo fora do plano com a chave da instalação — a chamada SEGUE até o prazo', {
      ...comum,
      origem_da_escolha: d.origem,
      recusa_a_partir_de: RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE,
    });
    return;
  }
  const erro = new LlmModeloForaDoPlanoError();
  await registrarFalha(d.db, {
    input: d.input,
    purpose: d.purpose,
    provider: d.provider,
    model: d.model,
    origem: d.origem,
    latencyMs: 0,
    erro,
  }).catch(() => {
    // Gravar a recusa não pode impedir a recusa.
  });
  d.log?.warn('llm: chamada recusada — modelo fora do plano com a chave da instalação', { ...comum, origem_da_escolha: d.origem });
  throw erro;
}

/**
 * Executa a recusa de UM dos dois tetos: item na Central, linha de erro em
 * `llm_calls`, log e o `throw`.
 *
 * `ref_kind`/`ref_id` existem para que ALGUÉM possa fechar o item: o insert de
 * antes não gravava ref nenhum, e nenhum auto-resolvedor o alcançava. E o dedup
 * olha o `ref_kind` (spec da cobrança §5): sem ele, o item aberto do plano
 * calaria o do orçamento da org, e vice-versa. `refKind` é uma união fechada,
 * por isso entra literal no SQL.
 */
async function recusarPorTeto(
  d: EntradaDoGate,
  r: {
    refKind: 'ai_budget' | 'plano';
    titulo: string;
    corpo: string;
    erro: LlmBudgetExceededError;
    gastoCents: number;
    tetoCents: number;
    inicio: number;
  },
): Promise<never> {
  await d.db.query(
    `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
     select $1, 'budget_exceeded', 'critical', $2, $3, '${r.refKind}', $1
     where not exists (
       select 1 from agent_inbox_items
       where organization_id = $1 and kind = 'budget_exceeded' and status = 'open'
         and ref_kind = '${r.refKind}'
     )
     -- on conflict SEM ALVO pela mesma razão do statement do orçamento
     -- (SQL_ORCAMENTO): a forma com alvo exige que o índice já exista, e um
     -- clone fora de ordem falharia aqui com 42P10 — trocando a RECUSA (o erro
     -- lançado abaixo) por um erro de banco. Sem alvo, se outro processo abriu o
     -- mesmo item entre a guarda e o insert, a linha não entra e a recusa
     -- continua valendo. Cada família tem o seu índice (0540 para o orçamento
     -- da org; o da cobrança para o plano), então um não cala o outro.
     on conflict do nothing`,
    [d.organizationId, r.titulo, r.corpo],
  );
  // A recusa vira LINHA em llm_calls: a tela /app/ai/runs nasceu porque
  // "llm_calls só registrava sucesso", e o único caso em que o agente para DE
  // PROPÓSITO continuava invisível.
  await registrarFalha(d.db, {
    input: d.input,
    purpose: d.purpose,
    provider: d.provider,
    model: d.model,
    origem: d.origem,
    latencyMs: Date.now() - r.inicio,
    erro: r.erro,
  }).catch(() => {
    // Gravar a recusa não pode impedir a recusa.
  });
  d.log?.warn(
    r.refKind === 'plano' ? 'llm: chamada recusada pelo teto de IA do plano' : 'llm: chamada recusada por orçamento',
    {
      organization_id: d.organizationId,
      purpose: d.purpose,
      provider: d.provider,
      model: d.model,
      gasto_cents: r.gastoCents,
      teto_cents: r.tetoCents,
    },
  );
  throw r.erro;
}

/**
 * Deixa o rastro da recusa por endereço da empresa com chave da instalação e
 * DEVOLVE o erro — quem chama o lança (`throw await …`), para a recusa ficar
 * visível no ponto em que acontece.
 *
 * Três rastros, cada um para um leitor:
 *
 *  - **Aviso na Central**, para quem administra a empresa, com a instrução.
 *    `kind='other'` sem referência, e não um kind próprio: kind novo exige
 *    reconstruir o CHECK de `agent_inbox_items.kind` (migration + bloco único do
 *    baseline), o mesmo custo que `pacing/aviso-de-janela.ts` recusou pelo mesmo
 *    motivo. SEM referência de propósito: com `ref_kind` fora da política de
 *    `other`, a Central mostraria "Este contexto não está disponível para
 *    você", frase falsa aqui; sem referência ela mostra a orientação do kind. A
 *    dedup é pelo TÍTULO aberto — uma rajada de conversas vira UM aviso.
 *  - **Linha em `llm_calls`**, para a tela de Execuções dizer o que fazer
 *    (`error_code='endereco_exige_chave_da_empresa'`). A tabela que explica o
 *    silêncio não pode ficar vazia justamente numa recusa nossa.
 *  - **Log**, para quem lê o contêiner.
 *
 * Nenhum dos três pode impedir a recusa: falha ao gravar vira log, e o erro
 * devolvido é sempre o da recusa.
 */
async function registrarRecusaDeEnderecoSemChave(d: {
  db: pg.Pool;
  input: RunModelCallInput;
  purpose: string;
  provider: string;
  model: string;
  origem: string;
  baseUrl: string;
  /** `avisa` antes do prazo (a chamada segue), `recusa` depois dele. */
  degrau: 'avisa' | 'recusa';
  log?: Logger;
}): Promise<LlmEnderecoExigeChaveDaEmpresaError | null> {
  const erro = new LlmEnderecoExigeChaveDaEmpresaError();
  const comum = {
    organization_id: d.input.tenantId,
    purpose: d.purpose,
    provider: d.provider,
    model: d.model,
  };

  try {
    const idioma = await idiomaDoGate(d.db, d.input.tenantId);
    await d.db.query(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body)
       select $1, 'other', 'critical', $2, $3
       where not exists (
         select 1 from agent_inbox_items
         where organization_id = $1 and kind = 'other' and title = $2 and status = 'open'
       )`,
      [
        d.input.tenantId,
        tituloDoEnderecoSemChave(d.degrau, idioma),
        corpoDoAvisoDeEnderecoSemChave({
          purpose: d.purpose,
          provider: d.provider,
          baseUrl: d.baseUrl,
          degrau: d.degrau,
          idioma,
        }),
      ],
    );
  } catch (err) {
    d.log?.warn('llm: o aviso da recusa por endereço sem chave da empresa não abriu — a recusa segue', {
      ...comum,
      ...normalizarErro(err),
    });
  }

  if (d.degrau === 'avisa') {
    // A chamada SEGUE até o prazo: gravar uma linha de FALHA em `llm_calls`
    // para uma chamada que vai acontecer seria mentira na tela de Execuções —
    // ela vira a linha normal da chamada, logo abaixo, como qualquer outra.
    d.log?.warn(
      'llm: endereço da empresa com a chave da instalação — a chamada SEGUE até o prazo',
      { ...comum, recusa_a_partir_de: RECUSA_A_PARTIR_DE },
    );
    return null;
  }

  await registrarFalha(d.db, {
    input: d.input,
    purpose: d.purpose,
    provider: d.provider,
    model: d.model,
    origem: d.origem,
    latencyMs: 0,
    erro,
  }).catch(() => {
    // Gravar a recusa não pode impedir a recusa.
  });

  d.log?.warn('llm: chamada recusada — endereço escolhido pela empresa com a chave da instalação', comum);
  return erro;
}

/**
 * A CAUDA DO LAÇO DE TOOLS TAMBÉM VAI PARA O CACHE (só Anthropic, só laço).
 *
 * O prefixo estável (tools + system) já tem breakpoints de 1 h. Mas numa resposta
 * com laço de tools cada passo reenvia a abertura (checkpoint, contexto do lead,
 * histórico, mensagem) e os resultados dos passos anteriores — e isso ficava
 * DEPOIS do último breakpoint, cobrado a preço cheio em todo passo. Medido numa
 * instalação real (27/09/2026): ~3,5 passos por resposta, ~12 mil tokens sem
 * cache por passo, 46% do custo da resposta.
 *
 * `cache_control` no nível do pedido põe um breakpoint automático no fim da
 * conversa: o passo 2 em diante lê do cache o que o passo anterior já mandou. TTL
 * de 5 min: os passos de uma resposta são segundos, e 5 min custa menos para
 * escrever que 1 h. É o 3º de 4 breakpoints, e o de 1 h vem antes do de 5 min,
 * como a API exige. Fora do laço (um passo só) não entra: escrever sem reler
 * só encarece.
 */
export function cacheDaCauda(
  provider: string,
  maxSteps: number | undefined,
): { providerOptions?: { anthropic: { cacheControl: { type: 'ephemeral'; ttl: '5m' } } } } {
  if (provider !== 'anthropic' || !haLacoDeFerramentas(maxSteps)) return {};
  return { providerOptions: { anthropic: { cacheControl: { type: 'ephemeral', ttl: '5m' } } } };
}

/** A regra ÚNICA de "há laço": decide a cauda na Anthropic direta e na OpenRouter. */
export function haLacoDeFerramentas(maxSteps: number | undefined): boolean {
  return maxSteps !== undefined && maxSteps > 1;
}

/**
 * O corpo da resposta fica no resultado SÓ na OpenRouter oficial: é lá que mora
 * `usage.cost`, o valor que ela cobrou — o schema do SDK descarta o campo, e o
 * `include.responseBody` do `ai` nasce desligado. Não muda o pedido. Gateway do
 * operador não entra: o critério é o mesmo `ehOpenRouterOficial` da fábrica.
 */
export function corpoDaOpenRouterNoResultado(
  provider: string,
  baseUrl: string | undefined,
): { include?: { responseBody: true } } {
  return provider === 'openrouter' && ehOpenRouterOficial(baseUrl) ? { include: { responseBody: true } } : {};
}

/**
 * As organizações em que ESTE processo abriu o aviso de "a IA inteira está fora"
 * (#4610) e ainda não viu uma chamada passar.
 *
 * Existe para o fechamento custar uma query RARA em vez de uma por chamada:
 * `runModelCall` é o caminho quente de todo turno, classificação e compaction, e
 * um `update` na Central em cada sucesso seria pagar por um aviso que quase
 * nunca está aberto. O preço do memo é de processo: quem reiniciar com um item
 * aberto só o fecha no próximo sucesso que ele mesmo presenciar — e o item
 * continua verdadeiro nesse intervalo.
 */
const organizacoesComAvisoDeIaFora = new Set<string>();

/**
 * O uso que os PASSOS JÁ TERMINADOS de uma tentativa consumiram (#5019).
 *
 * O turno usa `generateText` multi-passo. Quando o passo 2 ou 3 falha (timeout,
 * 5xx, recusa, abort), o SDK lança sem devolver o `usage` do TURNO — mas os
 * passos anteriores foram requisições de verdade, e o provedor já as cobrou.
 * `registrarFalha` lia só o erro e gravava tudo em zero, então esse gasto
 * desaparecia de `llm_calls`. `onStepEnd` entrega cada passo assim que ele
 * termina; o acumulador guarda os tokens e o `usage` cru (de onde sai a divisão
 * de cache e o custo informado pela OpenRouter) até a falha.
 *
 * `usage` pode faltar num passo (provedor que não mede, resposta cortada): o
 * campo que veio conta, o que não veio não vira zero inventado — e o custo só
 * existe se houver preço E uso medido.
 */
type UsoDoPasso = {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  raw?: unknown;
};

type PassoDaTentativa = { usage?: UsoDoPasso; response?: { body?: unknown } };

type UsoDosPassosDaTentativa = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  passos: PassoDaTentativa[];
};

/** O acumulado pronto para a linha de erro — custo resolvido, ou `null` sem passo. */
type UsoRegistravel = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  passos: number;
  costCents: number | null;
};

/** O `usage` como vai para `llm_calls` — a divisão de 1 h só existe quando medida. */
type UsoGravado = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite1hTokens?: number;
};

function acumuladorDeUsoVazio(): UsoDosPassosDaTentativa {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, passos: [] };
}

/** Um passo terminou: soma o que ele mediu e guarda o `usage` cru para o preço. */
function acumularUsoDoPasso(uso: UsoDosPassosDaTentativa, passo: PassoDaTentativa): void {
  const medido = passo.usage;
  if (medido !== undefined) {
    uso.inputTokens += medido.inputTokens ?? 0;
    uso.outputTokens += medido.outputTokens ?? 0;
    uso.cacheReadTokens += medido.inputTokenDetails?.cacheReadTokens ?? 0;
    uso.cacheWriteTokens += medido.inputTokenDetails?.cacheWriteTokens ?? 0;
  }
  // Só o que o preço LÊ fica retido: o `usage` (com o cru, de onde sai a divisão
  // do cache) e o corpo da resposta (o `usage.cost` da OpenRouter). O passo
  // inteiro carrega texto e resultado de ferramenta, e guardar todos os passos
  // de um turno longo até o fim seria memória para nada.
  uso.passos.push({
    ...(medido !== undefined ? { usage: medido } : {}),
    ...(passo.response !== undefined ? { response: { body: passo.response.body } } : {}),
  });
}

/**
 * Quanto este atendimento já gastou, somado do que ele gravou em `llm_calls`:
 * classificadores, compactação e tentativas anteriores do mesmo job entram, sem
 * contador em memória para se perder numa retomada.
 *
 * Falha de leitura não para o atendimento — a mesma régua do orçamento mensal —
 * e vai para o log.
 */
export async function gastoDoAtendimento(
  db: pg.Pool,
  input: Pick<RunModelCallInput, 'tenantId' | 'jobId' | 'previewRunId'>,
  log?: Logger,
): Promise<number> {
  const [coluna, id] = input.jobId ? ['job_id', input.jobId] : ['preview_run_id', input.previewRunId];
  if (!id) return 0;
  try {
    const { rows } = await db.query<{ gasto: string | number | null }>(
      `select sum(cost_cents) as gasto from llm_calls where organization_id = $1 and ${coluna} = $2`,
      [input.tenantId, id],
    );
    return Number(rows[0]?.gasto ?? 0);
  } catch (err) {
    log?.warn('llm: gasto do atendimento não pôde ser lido — a chamada SEGUE', {
      organization_id: input.tenantId,
      ...normalizarErro(err),
    });
    return 0;
  }
}

export async function runModelCall(db: pg.Pool, cfg: LlmEdgeConfig, input: RunModelCallInput, deps: RunModelCallDeps = {}) {
  // O knob do raciocínio da DeepSeek entra pela fábrica: `deepseekThinking` só é
  // lido pela fábrica `deepseek`, então os outros provedores não têm como mudar.
  const registry = deps.registry ?? createDefaultRegistry({ deepseekThinking: cfg.deepseekThinking });
  const purpose = input.purpose ?? 'agent_turn';

  // A config da org é lida ANTES da decisão porque o resolvedor precisa dela
  // como último degrau da precedência (o padrão, quando ninguém mais opinou).
  const doAssistente = ehPontoDoAssistente(purpose);
  if (doAssistente && (input.llmOverride || input.model || input.reservaDeFormato)) {
    throw new Error('Escolha o modelo do assistente no painel de provedores.');
  }
  // A empresa pode ter chave apenas no provedor do ponto. Leia a escolha antes
  // de abrir a credencial. Nesta conversa, nem a reserva usa chave da instalação.
  const bindingLido = doAssistente ? await carregarBinding(db, input.tenantId, purpose) : undefined;
  if (doAssistente) cfg = { ...cfg, somenteCredencialDaEmpresa: true };
  const credencialInicial = bindingLido
    ? { provider: bindingLido.provider, credentialId: bindingLido.credential_id }
    : input.llmOverride;
  const padrao = await resolveOrgLlmConfig(db, cfg, input.tenantId, credencialInicial);

  // O painel de provedores entra AQUI, e é o que faz `purpose` deixar de ser
  // só um rótulo de custo e virar decisão. Sem binding configurado, `decisao`
  // reproduz exatamente o comportamento anterior — a origem volta como
  // 'variavel_de_ambiente' ou 'padrao_da_organizacao'.
  const decisao = input.reservaDeFormato ? decisaoDaReservaDeFormato(input, purpose, padrao) : await decidirParaOSeam(db, {
    organizationId: input.tenantId,
    purpose,
    ...(bindingLido !== undefined ? { bindingLido } : {}),
    modeloDoCallSite: input.model,
    ...(input.modeloDoAmbiente ? { modeloDoAmbiente: true as const } : {}),
    overrideDoAgente:
      input.llmOverride === undefined
        ? null
        : {
            provider: input.llmOverride.provider ?? padrao.provider,
            credentialId: input.llmOverride.credentialId ?? null,
            model: input.model,
          },
    padraoDaOrganizacao: { provider: padrao.provider, defaultModel: padrao.defaultModel },
    modelosHabilitados: padrao.enabledModels,
  }, deps.log ? { log: deps.log } : {});

  // Só re-resolve a credencial quando a decisão aponta para OUTRA que não a já
  // carregada — decifrar duas vezes a mesma chave é custo puro no caminho
  // quente, e cada decifragem é mais um instante com plaintext em memória.
  //
  // A condição olha para o QUE FOI DECIDIDO, nunca para o rótulo da origem. Ela
  // já foi `decisao.origem === 'binding' && (…)`, e amarrar a correção a um
  // rótulo é o que permite decisão e execução divergirem: qualquer ramo que
  // devolvesse um provider fora do já resolvido saía com a chave do outro —
  // silenciosamente, porque `factory` usa `config.provider` e não
  // `decisao.provider`. `padrao` foi resolvido com `input.llmOverride`, então
  // comparar contra ele é comparar contra o que de fato está carregado.
  const credencialJaCarregada = credencialInicial?.credentialId ?? null;
  const precisaOutraCredencial =
    decisao.provider !== padrao.provider ||
    (decisao.credentialId !== null && decisao.credentialId !== credencialJaCarregada);

  let config = precisaOutraCredencial
    ? await resolveOrgLlmConfig(db, cfg, input.tenantId, {
        provider: decisao.provider,
        credentialId: decisao.credentialId,
      })
    : padrao;

  // A credencial que esta config foi carregada para atender. Só a config principal a carrega: as
  // reservas resolvem sem credencial (`credentialId: null`), e são outros objetos.
  const configPedida = config;
  const credencialPedida =
    (precisaOutraCredencial ? decisao.credentialId : (credencialInicial?.credentialId ?? null)) !== null;
  const modeloDecidido = decisao.modelId;
  if (modeloDecidido === null || modeloDecidido === undefined) {
    throw new Error(
      'modelo LLM não definido — configure o ponto no painel de provedores, ' +
        'organizations.settings.llm.default_model, ou passe input.model',
    );
  }
  // `model`/`origem` podem mudar UMA vez: quando o modelo econômico do
  // classificador é recusado, a chamada se repete no modelo de antes (abaixo).
  let model: string = modeloDecidido;
  let origem = decisao.origem;
  // ═══ O PAR (PROVEDOR, MODELO) ANTES DE QUALQUER BYTE ═══
  //
  // `config.provider` é quem de fato recebe a requisição (`registry` é lido por
  // ele, não por `decisao.provider`), e é contra ele que o modelo é conferido.
  // Sem esta linha, um `settings.llm` legado mandava `claude-sonnet-5` para o
  // endpoint da OpenAI e o primeiro aviso era o 400 do provedor — dentro do
  // try, na fila, com retry (issue #2377). Aqui a recusa é anterior a tudo: o
  // log sai com provedor, modelo, propósito e origem da configuração, e o erro
  // carrega o motivo pronto para a tela de Execuções.
  const par = validarParProvedorModelo(config.provider, model);
  if (!par.valido) {
    deps.log?.error('llm: par provedor+modelo recusado antes de sair byte', {
      organization_id: input.tenantId,
      purpose,
      provider: config.provider,
      model,
      origem_da_escolha: decisao.origem,
      motivo: par.motivo,
    });
    throw new ParProvedorModeloInvalidoError(config.provider, model, par.motivo, purpose);
  }
  if (config.enabledModels.length > 0 && !config.enabledModels.includes(model)) {
    throw new LlmModelNotEnabledError(model);
  }
  const factory = registry[config.provider];
  if (factory === undefined) {
    throw new LlmProviderUnknownError(config.provider);
  }
  const parsedParams = paramsSchema.safeParse(config.params);
  if (!parsedParams.success) {
    throw new Error('params inválidos em organizations.settings.llm.params — corrija a config da org');
  }
  const { temperature, topP, topK, maxOutputTokens } = parsedParams.data;

  // ═══ A CHAVE DA INSTALAÇÃO NÃO VAI PARA O ENDEREÇO DA EMPRESA ═══
  //
  // `decisao.baseUrl` só existe quando o ponto tem endereço próprio, e ele vem
  // de `ai_purpose_bindings` — tabela POR ORGANIZAÇÃO, editada por quem a
  // administra. `config.origemDaChave` diz se a chave carregada é dela ou é o
  // `.env` que paga a conta de todas as empresas do servidor. Juntos, os dois
  // mandariam a chave da instalação para um endereço que UMA empresa escolheu.
  // Decisão 22-a do dono do produto: endereço próprio exige chave própria.
  //
  // A condição olha para o que foi DECIDIDO e CARREGADO, nunca para o rótulo
  // `decisao.origem` — mesma regra de `precisaOutraCredencial` acima. E vem
  // antes do teto: é recusa de configuração, e consultar gasto para uma chamada
  // que não vai sair seria custo à toa. O mesmo corte vale no worker de mídia
  // (`workers/media-derive-worker.ts`), pela mesma fonte.
  //
  // ═══ EM DOIS TEMPOS, E O SEGUNDO ENTRA SOZINHO ═══
  //
  // Recusar no instante da atualização obrigaria quem opera a agir ANTES de
  // atualizar — o que, pela régua de versionamento, é major, e major só sai
  // quando o dono do produto pede (decisão dele, 19/09/2026, doc 40). Então
  // até `RECUSA_A_PARTIR_DE` a chamada SEGUE e o aviso na Central traz a DATA;
  // a partir dela, a recusa entra sem ninguém precisar reabrir o assunto.
  // A regra e o relógio injetável moram em `./prazo-do-endereco-proprio.ts`.
  if (decisao.baseUrl && config.origemDaChave === 'chave_da_instalacao') {
    const erroOuNulo = await registrarRecusaDeEnderecoSemChave({
      db,
      input,
      purpose,
      provider: config.provider,
      model,
      origem: decisao.origem,
      baseUrl: decisao.baseUrl,
      degrau: degrauDoEnderecoProprio(deps.agora ?? new Date()),
      ...(deps.log ? { log: deps.log } : {}),
    });
    if (erroOuNulo) throw erroOuNulo;
  }

  // ═══ O TETO, LOGO ANTES DE SAIR BYTE ═══
  //
  // Fica DEPOIS da resolução de modelo/provider, e não antes como o
  // `assertBudget` de origem, por uma razão de informação: a recusa agora vira
  // linha em `llm_calls`, e aquela tabela tem `model text not null`. Chamado no
  // ponto antigo, o gate teria de inventar um nome de modelo para gravar — e um
  // valor inventado numa tabela de auditoria é pior que a linha faltando.
  // Continua ANTES de qualquer byte ao provedor, que é a propriedade que
  // importa: bloqueio custa zero token.
  // O mesmo gate, para QUALQUER provedor que vá falar nesta chamada —
  // inclusive a reserva que a assinatura pode acionar mais abaixo (mesma
  // organização, mesmo purpose, mesmo teto: recusar na assinatura e deixar a
  // reserva passar seria o mesmo furo de antes, com outro nome).
  const entradaDoGate = (cfgUsada: OrgLlmConfig): EntradaDoGate => ({
      db,
      organizationId: input.tenantId,
      orcamentoDaConfig: cfgUsada.orcamento,
      orcamentoIndisponivelPorque: cfgUsada.orcamentoIndisponivelPorque,
      // A chave EFETIVA da instalação: a linha escrita na tela de admin vence, e
      // o valor do `.env` (que veio na config) é o PISO. A leitura é feita AQUI,
      // a cada chamada, porque é aqui que a decisão acontece — um snapshot no
      // boot faria o kill switch da tela só valer depois de reiniciar o worker
      // (issue #1034). Sem banco lido nesta vida do processo, isto é o de hoje.
      chave: chaveDeOrcamentoDaInstalacao(cfg.budgetEnforcement ?? 'on'),
      // Teto do PLANO só vale para a chave da instalação (PR 2 da cobrança): a de cada uso decide.
      origemDaChave: cfgUsada.origemDaChave,
      purpose,
      provider: cfgUsada.provider,
      model,
      // A origem CORRENTE: depois da troca para a reserva, é a da reserva que fala.
      origem,
      input,
      ...(deps.log ? { log: deps.log } : {}),
      ...(deps.agora ? { agora: deps.agora } : {}),
      ...(credencialPedida && cfgUsada === configPedida ? { credencialPedida: true } : {}),
    });
  const gateDeOrcamento = (cfgUsada: OrgLlmConfig): Promise<void> => aplicarOrcamento(entradaDoGate(cfgUsada));
  await gateDeOrcamento(config);

  const teto = input.tetoDeCusto;
  const corte: { gastoCents: number; jaRespondeu: boolean | null } = { gastoCents: 0, jaRespondeu: null };
  if (teto !== undefined) {
    corte.gastoCents = await gastoDoAtendimento(db, input, deps.log);
    if (corte.gastoCents >= teto.centavos) {
      const erro = new LlmTetoDoAtendimentoError(corte.gastoCents, teto.centavos);
      await registrarFalha(db, {
        input,
        purpose,
        provider: config.provider,
        model,
        origem,
        latencyMs: 0,
        erro,
      }).catch(() => {
        // Gravar a recusa não pode impedir a recusa.
      });
      throw erro;
    }
  }

  // Disciplina de cache: o prefixo estável org-wide (system do playbook + tools
  // em ordem determinística) ganha os breakpoints AQUI, no seam — call sites
  // passam system/tools crus. Tudo por-lead vive em input.messages, DEPOIS do
  // breakpoint. TTL: knob LLM_CACHE_TTL; '1h' é a doutrina.
  const prefix = buildStablePrefix({
    system: input.system,
    tools: input.tools,
    cacheTtl: cfg.cacheTtl ?? '1h',
    esquemaSemPadrao: cfg.esquemaSemPadrao,
  });

  let startedAt = Date.now();
  let result: Awaited<ReturnType<typeof generateText>>;

  /**
   * O acumulado da tentativa que está no ar (#5019). Cada `chamarCom` zera
   * antes de sair byte: a linha de erro conta só os passos DAQUELA tentativa, e
   * a reserva não herda o uso do principal (ela grava a própria linha).
   */
  let usoDaTentativa = acumuladorDeUsoVazio();

  /**
   * O `usage` GRAVADO e o custo DECIDIDO de uma resposta — a mesma conta para o
   * sucesso (a resposta inteira) e para a linha de erro (`#5019`, o acumulado
   * dos passos que terminaram antes da falha). Ter um lugar só é o que impede o
   * custo da falha de divergir do custo do sucesso.
   *
   * A tabela estática do motor é a PRIMEIRA verdade. Quando ela não conhece o id
   * — o caso do provedor PERSONALIZADO, que serve qualquer modelo de qualquer
   * preço (#3013: 180 chamadas de `openai/gpt-oss-120b` no Groq, custo nulo) —, o
   * preço da linha sai do catálogo da INSTALAÇÃO (`ai_models`/`ai_pricing`, as
   * mesmas tabelas que `lib/ai/cost.ts` e `lib/ai/runtime/cost.ts` já consultam).
   * Sem preço em nenhum dos dois o custo continua `null` — mas com aviso no log,
   * nunca calado, e nunca um 0 inventado.
   *
   * Na OpenRouter oficial, o número que vale é o que ELA cobrou (`usage.cost` de
   * cada passo, com a regra de BYOK em `custoInformadoPeloOpenRouter`): ela só
   * devolve `cache_write_tokens`, sem a divisão 5 min / 1 h que a tabela precisa,
   * e ids com ponto (`anthropic/claude-haiku-4.5`) não casam a tabela. Sem o
   * número (campo ausente), vale a tabela, como antes. Gateway do operador NUNCA
   * informa o próprio custo: o critério é o endereço da chamada que de fato
   * rodou. A REGRA ÚNICA mora em `custo-da-chamada.ts` (issue #4697); aqui são
   * só a RESOLUÇÃO dos valores.
   */
  const usoECustoDaResposta = async (
    resultado: { usage: UsoDoPasso; steps?: ReadonlyArray<PassoDaTentativa>; response?: { body?: unknown } },
    cfgUsada: OrgLlmConfig,
    modelo: string,
    baseUrl: string | undefined,
  ): Promise<{ usage: UsoGravado; decidido: ReturnType<typeof decidirCustoDaChamada> }> => {
    const cacheWriteTokens = resultado.usage.inputTokenDetails?.cacheWriteTokens ?? 0;
    // A gravação de cache custa 1.25× a entrada em 5m e 2× em 1h. Quando o
    // provedor diz quanto foi de cada (`cache_creation` da Anthropic), cada
    // parcela vai pela sua tarifa; senão, vale o TTL que gravou o prefixo
    // estável. Cobrar tudo a 1h superfaturava ~16% do mês (medido contra a
    // fatura em 17/10/2026).
    const cacheWrite1hTokens = gravacaoDeUmaHora(usosCrusDosPassos(resultado), cacheWriteTokens);
    const usage = {
      inputTokens: resultado.usage.inputTokens ?? 0,
      outputTokens: resultado.usage.outputTokens ?? 0,
      cacheReadTokens: resultado.usage.inputTokenDetails?.cacheReadTokens ?? 0,
      cacheWriteTokens,
      ...(cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens } : {}),
    };
    const informado =
      cfgUsada.provider === 'openrouter' && ehOpenRouterOficial(baseUrl)
        ? custoInformadoPeloOpenRouter(resultado)
        : undefined;
    const daTabelaDoMotor =
      informado === undefined
        ? (custoPorPassosComFaixaLonga(modelo, resultado) ??
          custoPorPassosComDegrauDoHaiku(modelo, resultado, cfg.cacheTtl ?? '1h') ??
          costCents(modelo, usage, cfg.cacheTtl ?? '1h'))
        : null;
    // O catálogo só é consultado quando a tabela não conhece o modelo: é o
    // caminho do provedor PERSONALIZADO e do modelo de catálogo (#3013), e não
    // pode virar uma ida ao banco em toda chamada.
    const doCatalogoDaInstalacao =
      daTabelaDoMotor === null && informado === undefined
        ? await custoDoModeloForaDoMotor(db, {
            model: modelo,
            provider: cfgUsada.provider,
            usage,
            log: deps.log,
          })
        : null;
    return {
      usage,
      decidido: decidirCustoDaChamada({
        provider: cfgUsada.provider,
        // O corte de DADO (issue #4697): resposta sem `usage` não vira `0`
        // (preço × 0 token) — vira nulo com motivo `sem_uso`.
        temUso: haUsoMedido(usage),
        informadoPeloProvedor: informado,
        daTabelaDoMotor,
        doCatalogoDaInstalacao,
      }),
    };
  };

  /**
   * O acumulado da tentativa que falhou, resolvido pelo MESMO caminho de custo
   * (#5019). Sem passo terminado, tokens zerados e custo `null`: a chamada não
   * consumiu nada, e `null` continua sendo "não sei", nunca "de graça". Com
   * passo, o custo segue a regra única e só fica nulo quando nenhum catálogo
   * conhece o modelo.
   */
  const usoRegistravel = async (
    cfgUsada: OrgLlmConfig,
    modelo: string,
    baseUrl: string | undefined,
  ): Promise<UsoRegistravel> => {
    const acumulado = usoDaTentativa;
    if (acumulado.passos.length === 0) {
      return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, passos: 0, costCents: null };
    }
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = acumulado;
    const tokens = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
    try {
      const { decidido } = await usoECustoDaResposta(
        {
          usage: { inputTokens, outputTokens, inputTokenDetails: { cacheReadTokens, cacheWriteTokens } },
          steps: acumulado.passos,
        },
        cfgUsada,
        modelo,
        baseUrl,
      );
      return { ...tokens, passos: acumulado.passos.length, costCents: decidido.costCents };
    } catch {
      // A resolução do preço pode ir ao banco (catálogo da instalação) e falhar.
      // Perder o preço não apaga o que o provedor já cobrou: os tokens medidos
      // vão, e o custo fica `null` — "não sei", como sempre.
      return { ...tokens, passos: acumulado.passos.length, costCents: null };
    }
  };

  // A MESMA chamada, em qualquer config: separar em função é o que permite a
  // assinatura ser refeita com a reserva SEM copiar o corpo (duas cópias do
  // `generateText` são duas cópias que um dia divergem — e a divergência seria
  // invisível, porque só uma delas rodaria).
  // O endereço da ÚLTIMA chamada que saiu — a que produziu `result`, inclusive
  // quando a reserva rodou. É ele que decide, lá embaixo, se o custo informado
  // no corpo da resposta vale: só a OpenRouter oficial fala por si. Um gateway
  // do operador cadastrado como `openrouter` poderia devolver `usage.cost` 0 e
  // furar o teto mensal e a cota do plano.
  let baseUrlDaChamadaEfetiva: string | undefined;
  const chamarCom = async (
    cfgUsada: OrgLlmConfig,
    fabrica: (typeof factory),
    opcoes: { soOEnderecoDaCredencial?: boolean } = {},
  ) => {
    // Cada tentativa começa do zero: o acumulado de uma chamada que já caiu não
    // pode entrar na linha da reserva (#5019).
    usoDaTentativa = acumuladorDeUsoVazio();
    // `decisao.baseUrl` só é preenchido quando o painel apontou um endpoint
    // (gateway OpenAI-compatível, ou modelo local). Providers canônicos
    // ignoram o terceiro argumento e vão ao endpoint intrínseco.
    // `config.baseUrl` é o da PRÓPRIA credencial e só o provedor personalizado
    // (#1642) tem um: o endereço nasce junto da chave, então o agente
    // publicado nele alcança o mesmo gateway que a tela testou ao salvar.
    // A MESMA constante decide o cache na fábrica, o corpo da resposta abaixo e
    // o custo informado: as decisões sobre "é a OpenRouter oficial?" não podem divergir.
    // A reserva de modelo fala com o endereço do PRÓPRIO provedor: o endereço
    // do ponto pertence ao principal, e é dele que a reserva está fugindo.
    const baseUrlDaChamada = opcoes.soOEnderecoDaCredencial
      ? (cfgUsada.baseUrl ?? undefined)
      : (decisao.baseUrl ?? cfgUsada.baseUrl ?? undefined);
    baseUrlDaChamadaEfetiva = baseUrlDaChamada;
    const pararNoTeto: StopCondition<ToolSet> = async (estado) => {
      if (teto === undefined) return false;
      // O laço já ia parar aqui: não houve corte, e o desfecho é o de sempre.
      if (input.maxSteps !== undefined && estado.steps.length >= input.maxSteps) return false;
      if (await input.pararQuando?.(estado)) return false;
      const { costCents: destaChamada } = await usoRegistravel(cfgUsada, model, baseUrlDaChamada);
      const gasto = (await gastoDoAtendimento(db, input, deps.log)) + (destaChamada ?? 0);
      if (gasto < teto.centavos) return false;
      corte.gastoCents = gasto;
      corte.jaRespondeu = await teto.jaRespondeu(estado);
      return true;
    };
    const opcoesBase = {
      // O 4º argumento só é lido pela fábrica `openrouter`, com o knob ligado. A
      // sessão é um hash — nenhum id de organização sai no corpo — e leva o
      // modelo, porque a fixação de provedor de origem é por modelo.
      model: fabrica(cfgUsada.apiKey, model, baseUrlDaChamada, {
        ttl: cfg.cacheTtl ?? '1h',
        cauda: haLacoDeFerramentas(input.maxSteps),
        sessao: createHash('sha256')
          .update([input.tenantId, input.agentId ?? '', purpose, model].join('|'))
          .digest('hex')
          .slice(0, 32),
      }),
      system: prefix.system,
      // A fita pode vir de outro provedor: o bloco de texto vazio que a OpenAI deixa ao
      // lado de uma chamada de ferramenta derruba o pedido inteiro na Anthropic.
      messages: semBlocosDeTextoVazios(input.messages),
      abortSignal: input.abortSignal,
      // #5019: o passo que TERMINA é uma requisição paga, mesmo quando um passo
      // seguinte lança. Sem este callback, o `usage` dele morre junto com o erro.
      onStepEnd: (passo: PassoDaTentativa) => acumularUsoDoPasso(usoDaTentativa, passo),
      tools: guardServiceTools(prefix.tools),
      // Prompt antigo que chama a ferramenta do catálogo coberta pela nativa: vai para a nativa.
      repairToolCall: chamadaPeloNomeDoCatalogo,
      stopWhen:
        input.maxSteps === undefined
          ? undefined
          : [
              stepCountIs(input.maxSteps),
              ...(input.pararQuando === undefined ? [] : [input.pararQuando]),
              ...(teto === undefined ? [] : [pararNoTeto]),
            ],
      ...cacheDaCauda(cfgUsada.provider, input.maxSteps),
    };

    if (cfgUsada.provider === PROVEDOR_POR_ASSINATURA) {
      // SIWC exige Responses API em streaming e store:false. A assinatura
      // também não aceita opções de amostragem/teto de saída que generateText
      // adiciona ao payload. Consumimos o stream completo aqui para preservar
      // o contrato síncrono do motor e capturar responseMessages dos tool calls.
      // O AI SDK devolve um `NoOutputGeneratedError` genérico quando o stream
      // só contém um erro. Guardamos o evento original para preservar status e
      // mensagem do provedor — a classificação e a reserva precisam reconhecer
      // 401/429, e a tela de Execuções precisa explicar a falha real.
      let erroOriginalDoStream: unknown = null;
      const streamed = streamText({
        ...opcoesBase,
        providerOptions: { openai: { store: false } },
        onError: ({ error }) => {
          erroOriginalDoStream = error;
        },
      });
      let text: string;
      let usage: Awaited<typeof streamed.usage>;
      let response: Awaited<typeof streamed.response>;
      let steps: Awaited<typeof streamed.steps>;
      let responseMessages: Awaited<typeof streamed.responseMessages>;
      let toolCalls: Awaited<typeof streamed.toolCalls>;
      // `finishReason` ('stop' | 'length' | 'tool-calls' | ...). O
      // ramo da assinatura monta o resultado à mão, então sem ele aqui o campo
      // FALTARIA no runtime (generateText devolve sozinho) e a detecção de
      // saída truncada ('length') cegaria exatamente no provedor de assinatura.
      let finishReason: Awaited<typeof streamed.finishReason>;
      try {
        [text, usage, response, steps, responseMessages, toolCalls, finishReason] = await Promise.all([
          streamed.text,
          streamed.usage,
          streamed.response,
          streamed.steps,
          streamed.responseMessages,
          // Lido por quem pede UMA ferramenta (propostas, valor da conversa).
          streamed.toolCalls,
          streamed.finishReason,
        ]);
      } catch (erroDoSdk) {
        throw erroOriginalDoStream ?? erroDoSdk;
      }
      // `responseMessages` NO NÍVEL DE CIMA, e não só dentro de `response`
      // (#2657): o motor lê o campo em inbound-turn.ts
      // (`turn.result.responseMessages`) e é ele que a chamada de fechamento
      // re-serializa. Sem ele o turno quebrava com `e is not iterable` 100 ms
      // DEPOIS de a resposta já ter saído — o modelo respondia, o cliente não
      // recebia. O satisfies é a régua: o compilador passa a cobrir cada campo
      // que o motor consome, que é o que o cast anterior escondia.
      const resultadoDoStream = {
        text,
        usage,
        response: { ...response, messages: responseMessages },
        responseMessages,
        steps,
        toolCalls,
        finishReason,
      } satisfies ResultadoDoModeloDoSeam;
      return resultadoDoStream as unknown as Awaited<ReturnType<typeof generateText>>;
    }

    return generateText({
      ...opcoesBase,
      // A chamada pode fixar a amostragem (`input.temperature`); sem ela vale o
      // knob da organização, como sempre foi.
      temperature: input.temperature ?? temperature,
      topP,
      topK,
      maxOutputTokens: tetoDeSaida(maxOutputTokens, input.maxOutputTokens),
      // Só aqui, e não em `opcoesBase`: o stream da assinatura não fala com a OpenRouter.
      ...corpoDaOpenRouterNoResultado(cfgUsada.provider, baseUrlDaChamada),
      // Só onde o `'none'` foi aceito pela API real (#2904). Nos de Chat Completions
      // (OpenRouter, Requesty, personalizado) o SDK manda `reasoning_effort` para
      // qualquer modelo; no Gemini 2.5 Pro vira `thinkingBudget: 0`, que o Google
      // documenta como recusado, e no 3.x Pro, `thinkingLevel: "minimal"`. Uma recusa
      // derrubaria a classificação em todo turno. Entram com a medição deles.
      ...(input.reasoning !== undefined && PROVEDORES_COM_RACIOCINIO_NENHUM_MEDIDO.has(cfgUsada.provider)
        ? { reasoning: input.reasoning }
        : {}),
    });
  };

  /**
   * O 401 DO TURNO RENOVE ANTES DE CAIR (#3371, fatia 4).
   *
   * `chamarComRetryUnicoEm401` existia em `lib/ai/pontos/renovacao-da-assinatura.ts`
   * e **não tinha chamador de produção** — só os testes dele. Consequência medida
   * em produção (cliente Obralivre): o access_token vencia, todo turno recebia
   * `401 · Provided authentication token is expired`, a chamada caía na política
   * de reserva e o cliente ficou ~26 h sem resposta, com cota sobrando.
   *
   * Agora, no caminho REAL do provedor de assinatura: um 401 → renova UMA vez pelo
   * mesmo caminho do botão de revalidar (`renovarAssinaturaNoTurno`, com a trava
   * de banco) → tenta UMA vez. Segundo 401 é devolvido como está e cai na política
   * de reserva que já existe — nada de laço aqui: o único lugar onde este seam
   * insiste é o degrau econômico do classificador, que é outro assunto.
   *
   * `recusaDaRenovacao` guarda o PORQUÊ da recusa (fatia 3): é ele que vira o
   * aviso único na Central (fatia 2) quando a conta precisa ser reconectada.
   */
  // Objeto e não `let`: o valor é escrito dentro do callback da renovação e lido
  // depois, no catch — e é a leitura DEPOIS que decide o aviso da Central.
  const renovacaoDoTurno: { recusa: string | null } = { recusa: null };

  // A espera do `em_curso`: a trava de banco vale `JANELA_DA_TRAVA_MS` (30 s) e
  // UMA troca de refresh_token leva poucos segundos. Espiar a credencial a cada
  // segundo, até 20 espiadas, cobre a rotação do vencedor sem amarrar o turno
  // por uma janela inteira. #4361.
  const PASSO_DA_ESPERA_EM_CURSO_MS = 1_000;
  const ESPIADAS_DA_ESPERA_EM_CURSO = 20;
  const dormir = deps.dormir ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /**
   * RELER a credencial depois da renovação (#4361), e dizer ao retry se vale
   * a pena repetir: só com um `access_token` DIFERENTE do que acabou de dar
   * 401. Sem isto, a 2ª tentativa saía com o MESMO `cfgUsada` — o token velho
   * no Authorization de novo, e `em_curso` nem esperava o dono da trava.
   *
   * Devolve `{ repetir: true }` quando a releitura achou o par novo (e grava a
   * config da 2ª tentativa em `releitura.cfg`), ou `{ repetir: false, motivo }`
   * quando não — aí o primeiro erro volta com o motivo e NENHUM segundo POST é
   * gasto contra um token que o provedor acaba de recusar.
   */
  const relerEConfigurarDaRenovacao = async (
    cfgUsada: OrgLlmConfig,
    situacao: 'renovacao_bem_sucedida' | 'em_curso',
    releitura: { cfg: OrgLlmConfig | null },
  ): Promise<unknown> => {
    // A renovação de sucesso se prova em UMA leitura; `em_curso` precisa de
    // tentativas porque o vencedor pode estar no meio do POST agora.
    const maxEspiadas = situacao === 'em_curso' ? ESPIADAS_DA_ESPERA_EM_CURSO : 1;
    for (let espiada = 0; espiada < maxEspiadas; espiada += 1) {
      if (espiada > 0) await dormir(PASSO_DA_ESPERA_EM_CURSO_MS);
      let access_token: string | null = null;
      try {
        const tokens = await lerLoginCodex({ admin: createAdminClient(), orgId: input.tenantId });
        access_token = tokens?.access_token ?? null;
      } catch {
        // Banco mudo na releitura: o token em uso é tudo o que temos, e insistir
        // com ele seria o POST certo de 401 que o issue manda não fazer.
        access_token = null;
      }
      if (access_token !== null && access_token !== cfgUsada.apiKey) {
        releitura.cfg = { ...cfgUsada, apiKey: access_token };
        return { repetir: true };
      }
    }
    return {
      repetir: false as const,
      motivo: situacao === 'em_curso' ? 'em_curso_sem_token_novo' : 'releitura_sem_token_novo',
    };
  };
  // O par tentativa/resposta do seam. Anotado porque o genérico de
  // `chamarComRetryUnicoEm401` inferiria só o ramo de SUCESSO e recusaria o de
  // erro — o tipo é o mesmo objeto, o retry único é que é o contrato.
  type TentativaDaAssinatura =
    | { ok: true; resultado: Awaited<ReturnType<typeof generateText>> }
    | { ok: false; erro: unknown };
  const chamarComRenovacaoNo401 = async (
    cfgUsada: OrgLlmConfig,
    fabrica: typeof factory,
  ): Promise<Awaited<ReturnType<typeof generateText>>> => {
    const releitura: { cfg: OrgLlmConfig | null } = { cfg: null };
    const { corpo, tentativas, motivoDaRenovacao } = await chamarComRetryUnicoEm401<TentativaDaAssinatura>({
      tentar: async () => {
        // A cada tentativa entra o PAR mais recente: a primeira usa o que o
        // resolvedor carregou; a segunda usa o que a releitura pós-renovação
        // achou no banco. Repetir com o `cfgUsada` de antes era o #4361 — o
        // token que acabou de dar 401 voltava no Authorization seguinte.
        const cfgDaVez = releitura.cfg ?? cfgUsada;
        try {
          return {
            status: 200,
            corpo: { ok: true as const, resultado: await chamarCom(cfgDaVez, fabrica) },
          };
        } catch (erro) {
          // O status do provedor, e não uma classe de erro: é o 401 que decide.
          return { status: normalizarErro(erro).http_status ?? 0, corpo: { ok: false as const, erro } };
        }
      },
      renovarApos401: async () => {
        const r = await renovarAssinaturaNoTurno({
          admin: createAdminClient(),
          orgId: input.tenantId,
        });
        if (r.ok) {
          deps.log?.warn('llm: a assinatura respondeu 401 — login renovado no meio do turno', {
            organization_id: input.tenantId,
            purpose,
            provider: cfgUsada.provider,
            model,
          });
          // A RENOVAÇÃO GRAVOU no banco e o `cfgUsada` deste turno é o snapshot
          // ANTERIOR a ela. Sem reler, a 2ª tentativa sairia com o token que
          // acabou de dar 401 (#4361).
          return await relerEConfigurarDaRenovacao(cfgUsada, 'renovacao_bem_sucedida', releitura);
        }
        const motivo = r.motivoDetalhe ? `${r.motivo}:${r.motivoDetalhe}` : r.motivo;
        // Só recusa de LOGIN vira aviso de conta desconectada. `em_curso` (outro
        // processo renovando dentro da trava) e `modulo_desligado` não dizem nada
        // sobre a conta — anunciá-la desconectada mandaria reconectar uma conta boa.
        if (r.motivo === 'falha' || r.motivo === 'nao_encontrada') {
          renovacaoDoTurno.recusa = motivo;
        }
        deps.log?.error('llm: a assinatura respondeu 401 e a renovação foi RECUSADA', {
          organization_id: input.tenantId,
          purpose,
          provider: cfgUsada.provider,
          model,
          motivo,
        });
        if (r.motivo === 'em_curso') {
          // Quem tem a trava de 30 s ESTÁ renovando agora: a repetição na hora
          // achava o token velho e gastava o retry num 401 certo (#4361). Espia
          // a credencial até o vencedor da trava gravar o par novo.
          return await relerEConfigurarDaRenovacao(cfgUsada, 'em_curso', releitura);
        }
        // `falha`, `nao_encontrada`, `modulo_desligado`: a renovação não mudou
        // nada no banco e não vai mudar. Repetir com o token que o provedor
        // ACABA de recusar é o POST desperdiçado que o issue manda não fazer —
        // devolve o primeiro erro com o motivo.
        return { repetir: false as const, motivo: 'renovacao_recusada' };
      },
    });
    // A desistência SEM segundo POST tem de ter nome no log do turno — o
    // silêncio da recusa foi exatamente a marca do incidente Obralivre.
    if (motivoDaRenovacao !== undefined) {
      deps.log?.warn('llm: 401 sem repetição — a renovação não entregou token novo', {
        organization_id: input.tenantId,
        purpose,
        provider: cfgUsada.provider,
        model,
        motivo: motivoDaRenovacao,
      });
    }
    if (corpo.ok) {
      if (tentativas > 1) {
        deps.log?.warn('llm: a chamada seguiu depois de renovar o login da assinatura', {
          organization_id: input.tenantId,
          purpose,
          tentativas,
        });
      }
      return corpo.resultado;
    }
    throw corpo.erro;
  };

  /**
   * A QUEDA DA ASSINATURA (#1639, item 3) — a metade que faltava da política.
   *
   * `decidirQuedaDoProvedor` já existe e é pura; o que faltava era respondê-lo:
   * `temChaveDeReserva` pergunta à MESMA escada de resolução se a chave `openai`
   * da empresa existe. Devolve a config da reserva quando a política manda cair,
   * e `null` quando o desfecho é o de sempre — o erro ORIGINAL é relançado, sem
   * um erro novo inventado no lugar dele.
   */
  const desfechoDaAssinatura = async (
    falha: unknown,
  ): Promise<
    | { acao: "tentar_reserva"; config: OrgLlmConfig; motivo: MotivoDaQueda }
    | { acao: "passar_para_humano"; motivo: MotivoDaQueda }
    | null
  > => {
    // O freio do provedor está DENTRO de decidirQuedaDoProvedor: nativo que
    // falhou continua falhando como sempre. Aqui só evitamos a pergunta ao
    // banco quando ela não vai ser ouvida.
    if (config.provider !== PROVEDOR_POR_ASSINATURA) return null;
    // Abort não é recusa de credencial: a pessoa cancelou, ou o worker parou.
    if (input.abortSignal?.aborted) return null;
    // `error_message` já vem redigida (chaves/Bearer fora) — e é só ela que a
    // classificação usa, para separar "token expirado" de "sem autorização" e,
    // agora, o 400 de cota da assinatura do 400 de payload (#3371).
    const { http_status: status, error_message: detalhe } = normalizarErro(falha);
    const temReserva = await temChaveDeReserva(db, cfg, input.tenantId);
    const decisaoDaQueda = decidirQuedaDoProvedor({
      provider: config.provider,
      status,
      detalhe,
      temChaveDeReserva: temReserva,
    });
    if (decisaoDaQueda === null) return null;
    if (decisaoDaQueda.acao === "passar_para_humano") {
      return { acao: "passar_para_humano", motivo: decisaoDaQueda.motivo };
    }
    try {
      const configDaReserva = await resolveOrgLlmConfig(db, cfg, input.tenantId, {
        provider: decisaoDaQueda.provedorDeReserva,
        credentialId: null,
      });
      return { acao: "tentar_reserva", config: configDaReserva, motivo: decisaoDaQueda.motivo };
    } catch {
      // A reserva existia na pergunta e sumiu na resolução (revogou no meio da
      // chamada). Errar com o erro ORIGINAL é dizer a verdade ao operador.
      return null;
    }
  };

  /**
   * A RESERVA DE MODELO CONFIGURADA (#4600) — o degrau que não depende de qual é
   * o provedor principal.
   *
   * A reserva da assinatura acima só existe para UM provedor. Com provedor
   * personalizado, OpenRouter, DeepSeek e afins, cota estourada (429), 5xx ou
   * tempo esgotado derrubavam o turno e o cliente ficava sem resposta até a cota
   * voltar. Aqui a reserva é o par (provedor, modelo) que a versão publicada do
   * agente aponta — de qualquer provedor já cadastrado na instalação.
   *
   * Três freios, e todos antes de gastar a segunda chamada:
   *  - desligado por padrão (sem configuração, `decidir…` devolve `null`);
   *  - só cota, servidor, tempo esgotado e SEM SALDO — erro de pedido (400/422
   *    sem a frase de saldo) e credencial recusada (401/403) NÃO caem, porque o
   *    mesmo corpo seria recusado de novo;
   *  - UMA tentativa: chamada daqui só existe no catch da chamada principal, e a
   *    política recusa a segunda por construção (`jaCaiuParaAReserva`).
   *
   * Falhou a reserva também? O erro ORIGINAL é o que sobe — e a linha de
   * `llm_calls` grava o provedor/modelo que falhou por último com origem
   * `reserva_do_modelo`, que é o que explica a troca na aba Execuções.
   *
   * #5873: a conta vazia da Anthropic chega como 400, o MESMO status de um corpo
   * malformado — por isso a frase do corpo (`FRASES_DE_SEM_SALDO`, a mesma lista
   * da fila) decide, e `provedorSemSaldo(falha)` é consultado aqui porque a frase
   * pode estar na `cause` e não no `detalhe` (o SDK embrulha o erro do provedor).
   */
  const chamarNaReservaDoModelo = async (
    falha: unknown,
  ): Promise<Awaited<ReturnType<typeof generateText>>> => {
    // Abort não é indisponibilidade: a pessoa cancelou, ou o worker parou.
    if (input.abortSignal?.aborted) throw falha;
    const { http_status: status, error_message: detalhe } = normalizarErro(falha);
    const decisaoDaReserva = decidirQuedaDoModeloDeReserva({
      reserva: input.llmOverride?.reservaDeModelo ?? null,
      status,
      detalhe,
      // A frase pode estar um nível abaixo no erro embrulhado: a fila espera a
      // recarga lendo a `cause`, e a reserva tem de ler o mesmo lugar.
      semSaldo: provedorSemSaldo(falha) !== null,
      // Esta função é chamada UMA vez, no catch da chamada principal: não há
      // laço, e a política recusa a segunda tentativa se alguém a chamar de novo.
      jaCaiuParaAReserva: false,
    });
    if (decisaoDaReserva === null) throw falha;
    const fabricaDaReservaDoModelo = registry[decisaoDaReserva.provedorDeReserva];
    // Sem fábrica para a reserva (registry de teste, provedor removido): o erro
    // original é o que interessa, e ele não muda de mão.
    if (fabricaDaReservaDoModelo === undefined) throw falha;
    const parDaReserva = validarParProvedorModelo(
      decisaoDaReserva.provedorDeReserva,
      decisaoDaReserva.modeloDeReserva,
    );
    if (!parDaReserva.valido) throw falha;
    let configDaReserva: OrgLlmConfig;
    try {
      configDaReserva = await resolveOrgLlmConfig(db, cfg, input.tenantId, {
        provider: decisaoDaReserva.provedorDeReserva,
        credentialId: null,
      });
    } catch {
      // O provedor da reserva existe na configuração e não tem chave (revogou no
      // meio do turno). Errar com o erro ORIGINAL é dizer a verdade ao operador.
      throw falha;
    }
    // A mesma conferência que o principal passou: modelo fora da lista que a
    // empresa liberou não é chamado, nem como reserva.
    if (
      configDaReserva.enabledModels.length > 0 &&
      !configDaReserva.enabledModels.includes(decisaoDaReserva.modeloDeReserva)
    ) {
      throw falha;
    }
    // #5019: o principal pode ter TERMINADO passos antes de estourar a cota, e o
    // provedor já cobrou por eles. A linha do principal sai AQUI, antes da
    // troca; se a reserva também falhar, o catch de fora grava a linha DELA com
    // o uso dela — uma linha por tentativa, nenhuma duplicada.
    await registrarFalha(db, {
      input,
      purpose,
      provider: config.provider,
      model,
      origem,
      latencyMs: Date.now() - startedAt,
      erro: falha,
      uso: await usoRegistravel(config, model, baseUrlDaChamadaEfetiva),
    }).catch(() => {});
    // O acumulado do principal já está gravado. Zerar AQUI (e não só no começo
    // do próximo `chamarCom`) impede que uma falha ANTES do próximo
    // `generateText` — o gate de orçamento da reserva, por exemplo — grave os
    // passos do principal na linha da reserva, que não gastou nada.
    usoDaTentativa = acumuladorDeUsoVazio();
    // A troca ANTES da nova tentativa: se a reserva também falhar, a linha de
    // `llm_calls` grava o provedor/modelo que de fato falhou por último.
    config = configDaReserva;
    model = decisaoDaReserva.modeloDeReserva;
    origem = 'reserva_do_modelo';
    await gateDeOrcamento(configDaReserva);
    deps.log?.warn('llm: modelo principal indisponível — chamada caiu na reserva de modelo', {
      organization_id: input.tenantId,
      purpose,
      provider: configDaReserva.provider,
      modelo_principal: modeloDecidido,
      modelo_de_reserva: decisaoDaReserva.modeloDeReserva,
      motivo: decisaoDaReserva.motivo,
      origem_da_escolha: origem,
    });
    startedAt = Date.now();
    try {
      return await chamarCom(configDaReserva, fabricaDaReservaDoModelo, { soOEnderecoDaCredencial: true });
    } catch (falhaDaReserva) {
      // #5873: a falha da RESERVA sobe sozinha, mas a da principal vai junto como
      // `cause`. Sem isso, o turno em que a principal está SEM SALDO e a reserva
      // falha por OUTRO motivo (5xx, frase desconhecida) perderia a espera de 6 h
      // da fila: hoje ela olha o erro da principal e reconhece o sem-saldo; depois
      // da troca passaria a olhar só o da reserva (`provedorSemSaldo` percorre a
      // `cause`, e é por isso que ela precisa existir).
      // Só quando a principal caiu por SALDO: em 429/5xx a causa faria o erro sem
      // status da reserva (tempo esgotado) herdar o status da principal em Execuções.
      throw provedorSemSaldo(falha) === null ? falhaDaReserva : comCausaDaPrincipal(falhaDaReserva, falha);
    }
  };

  /**
   * O MOTIVO que o turno lê quando a assinatura cai e não há reserva (#3371).
   *
   * Fica fora do erro tipado de propósito: o erro só nasce no catch de fora,
   * depois de a falha real virar linha em `llm_calls`, e até lá o catch da
   * chamada principal deixa o desfecho registrado sem mudar de mão.
   */
  let motivoParaHandoff: MotivoDaQueda | null = null;
  const motivoDoHandoff = (): MotivoDaQueda | null => motivoParaHandoff;

  /**
   * O ERRO ORIGINAL DA ASSINATURA, preservado para o registro (#4610).
   *
   * A queda troca `config` pela reserva e a falha que sobe é a DELA. Sem
   * guardar o erro da assinatura, a linha de `llm_calls` e o log contam só a
   * última metade da história: o incidente de 06/11 leu "chave de API
   * inválida" (a reserva) e trocou a chave errada, com a IA muda por seis
   * horas. Passe pelo `normalizarErro` UMA vez, aqui: ele já redige e trunca,
   * e é o mesmo caminho da linha gravada.
   */
  let erroDaAssinatura: ReturnType<typeof normalizarErro> | null = null;

  /**
   * QUEM caiu (#4610). `config` é trocada pela reserva logo abaixo, e a partir
   * dali `config.provider` é o provedor que assumiu — sem esta variável o aviso
   * diria que a reserva recusou duas vezes.
   */
  let provedorQueCaiu: string | null = null;

  /**
   * O erro da assinatura, lido por uma FUNÇÃO (#4610).
   *
   * O `let` acima é atribuído dentro do `catch` aninhado, e o TypeScript não
   * propaga essa atribuição para o `catch` de fora: lá ele estreita o valor para
   * `null` e qualquer `!== null` vira `never`. A leitura por closure devolve o
   * tipo DECLARADO — a união — e é o único jeito de usar os campos dos dois
   * lados sem um cast que mentiria.
   */
  const erroDaAssinaturaQueCaiu = (): ReturnType<typeof normalizarErro> | null => erroDaAssinatura;

  /**
   * POR QUE a chamada caiu na reserva da assinatura (#6304).
   *
   * A linha de sucesso de `llm_calls` já dizia qual provedor respondeu, mas não
   * dizia que a chamada tinha caído da assinatura nem por quê — o motivo
   * (`limite_de_uso`, `token_expirado`…) morria no `warn`. Fica ao lado do
   * erro da assinatura, atribuído no mesmo `catch` aninhado; por isso também é
   * lido por função, pelo mesmo motivo de estreitamento de tipo.
   */
  let motivoDaQuedaDaAssinatura: MotivoDaQueda | null = null;
  const motivoDaQuedaQueCaiu = (): MotivoDaQueda | null => motivoDaQuedaDaAssinatura;

  /**
   * Os campos do erro da assinatura para o log — o MESMO trio no aviso da queda
   * e no log da falha final. É função, e não expressão no call site, porque o
   * `catch` do `try` de dentro não estreita o tipo deste `let` lá fora (o TS lê
   * `never` no ramo positivo); e porque um nome só descreve o que foi perdido.
   */
  const camposDaAssinaturaQueCaiu = (): Record<string, unknown> => {
    const erro = erroDaAssinaturaQueCaiu();
    if (erro === null) return {};
    return {
      http_status_da_assinatura: erro.http_status,
      codigo_da_assinatura: erro.error_code,
      erro_da_assinatura: erro.error_message,
    };
  };

  try {
    input.abortSignal?.throwIfAborted();
    // `system` aceita SystemModelMessage (com providerOptions de cache) — igual
    // em v6 e v7 (smoke prova que o cacheControl continua virando cache_control).
    try {
      result =
        config.provider === PROVEDOR_POR_ASSINATURA
          ? await chamarComRenovacaoNo401(config, factory)
          : await chamarCom(config, factory);
    } catch (falhaDoPrincipal) {
      const desfecho = await desfechoDaAssinatura(falhaDoPrincipal);
      // #3371: a política disse "não há reserva, passa para humano". O erro
      // tipado só nasce DEPOIS de o catch de fora registrar a falha REAL em
      // `llm_calls` — por isso aqui só se marca o motivo e o erro original
      // segue viagem.
      if (desfecho?.acao === "passar_para_humano") {
        motivoParaHandoff = desfecho.motivo;
        throw falhaDoPrincipal;
      }
      const reserva = desfecho?.acao === "tentar_reserva" ? desfecho.config : null;
      const fabricaDaReserva = reserva === null ? undefined : registry[reserva.provider];
      // Sem fábrica para a reserva (registry de teste, provedor removido):
      // o erro original é o que interessa, e ele não muda de mão. Nesse caso a
      // reserva CONFIGURADA ainda pode atender — mas nunca as duas.
      if (reserva !== null && fabricaDaReserva !== undefined) {
        // A troca ANTES da nova tentativa: se a reserva também falhar, a linha de
        // `llm_calls` grava o provedor que de fato falhou por último, e não o que
        // a chamada começou a falar.
        // #4610: guardar QUEM caiu também — o aviso da Central é escrito depois da
        // troca, e sem isto diria que a reserva recusou duas vezes.
        provedorQueCaiu = config.provider;
        config = reserva;
        await gateDeOrcamento(reserva);
        // #4610: a queda troca `config` pela reserva e a falha que sobe é a DELA;
        // o erro ORIGINAL da assinatura fica guardado para o registro.
        erroDaAssinatura = normalizarErro(falhaDoPrincipal);
        motivoDaQuedaDaAssinatura = desfecho?.motivo ?? null;
        deps.log?.warn('llm: assinatura indisponível — chamada caiu na reserva', {
          organization_id: input.tenantId,
          purpose,
          provider: reserva.provider,
          model,
          origem_da_escolha: 'reserva_da_assinatura',
          motivo_da_queda: desfecho?.motivo ?? null,
          // Os dois lados do aviso: QUEM caiu, com status e mensagem (redigida),
          // e QUEM assumiu. Só o segundo existia — e é por isso que o aviso
          // apontava para o lugar errado.
          ...camposDaAssinaturaQueCaiu(),
        });
        result = await chamarCom(reserva, fabricaDaReserva);
        // #6304: só depois que a reserva RESPONDEU a linha de sucesso recebe a
        // origem própria e o motivo da queda. Se a reserva também falhar, a
        // linha de erro continua com a origem de antes e carrega o motivo junto.
        origem = 'reserva_da_assinatura';
      } else {
        // #4600: a assinatura não tem para onde cair, ou não é ela quem falhou.
        // A reserva configurada é o único degrau — e é UMA tentativa.
        result = await chamarNaReservaDoModelo(falhaDoPrincipal);
      }
    }
  } catch (err) {
    err = identificarConteudoBloqueado(err) ?? err;
    // ─── A LINHA QUE FALTAVA ────────────────────────────────────────────────
    //
    // Provedor recusou a chave, modelo não existe, conta sem saldo? A falha
    // vira linha em llm_calls ANTES de subir — a tabela que deveria explicar
    // não pode ficar vazia justo no caso que precisa de explicação. Grava e
    // RELANÇA: quem chama continua decidindo o que fazer com a falha.
    //
    // A reserva do MODELO (degrau econômico do classificador): recusado o
    // econômico, repete UMA vez no modelo que valia antes dele. Só para a
    // recusa que é do MODELO — não existe para esta chave (404) ou o acesso
    // foi negado (403). Instabilidade (5xx, 429) não troca de modelo: o
    // classificador já degrada sozinho. Orçamento nunca se repete. Resposta
    // fora do formato não é coberta — por isso só entram no degrau econômico
    // pontos que degradam sem repetir o turno. A falha coberta vira linha com
    // origem própria e em `warn`: o erro de verdade só existe se a reserva
    // também cair. O fechamento tem reserva de formato própria, em
    // `agent/abertura/checkpoint.ts` (`fecharOTurno`).
    const reservaDoModelo = decisao.reserva;
    const falhaDaReserva = normalizarErro(err);
    const { error_code: codigoDaFalha, http_status: statusDaFalha } = falhaDaReserva;
    const fabricaAtual = registry[config.provider];
    const vaiParaAReservaDoModelo =
      reservaDoModelo !== undefined &&
      fabricaAtual !== undefined &&
      (codigoDaFalha === 'modelo_inexistente' || statusDaFalha === 403) &&
      !(err instanceof LlmBudgetExceededError) &&
      input.abortSignal?.aborted !== true &&
      (config.enabledModels.length === 0 || config.enabledModels.includes(reservaDoModelo.modelId));
    const origemDaFalha = vaiParaAReservaDoModelo ? 'economico_coberto_pela_reserva' : origem;
    await registrarFalha(db, {
      input,
      purpose,
      provider: config.provider,
      model,
      origem: origemDaFalha,
      latencyMs: Date.now() - startedAt,
      erro: err,
      // #5019: o que os passos concluídos desta tentativa já custaram.
      uso: await usoRegistravel(config, model, baseUrlDaChamadaEfetiva),
      // A assinatura caiu antes desta falha: a linha conta as DUAS, senão o
      // operador troca a chave que não era a causa (#4610).
      erroDaAssinatura,
      motivoDaQueda: motivoDaQuedaQueCaiu(),
    }).catch(() => {
      // O log da falha não pode causar uma segunda falha.
    });
    // ─── O AVISO QUE A CENTRAL NÃO TINHA (#3371, fatia 2) ─────────────────────
    //
    // 401 com sinal de expiração + renovação RECUSADA = a conta desconectou e
    // ninguém vai saber. Foi assim que o cliente Obralivre passou ~26 h com 107
    // turnos recusados e a Central de avisos VAZIA. Um item por incidente (a
    // regra pura + o índice único da migration 9027), aberto aqui e fechado
    // sozinho pela rota do login novo. Best-effort: o turno já falhou, o aviso
    // não pode virar uma segunda falha.
    if (
      config.provider === PROVEDOR_POR_ASSINATURA &&
      statusDaFalha === 401 &&
      renovacaoDoTurno.recusa !== null
    ) {
      await sincronizarAvisoDaAssinatura(createAdminClient(), {
        organizationId: input.tenantId,
        conectada: false,
        recusa: renovacaoDoTurno.recusa,
      }).catch(() => 'falhou');
    }
    // ─── A IA INTEIRA FORA VIRA AVISO NA CENTRAL (#4610) ──────────────────────
    //
    // `erroDaAssinatura !== null` é a marca de que a queda aconteceu: a
    // assinatura recusou, a chamada foi para a reserva e a reserva também
    // recusou. Não sobrou provedor nenhum para esta organização — o cliente
    // escreve e fica sem resposta.
    //
    // O aviso do #3598 só abria com 401 de LOGIN. No incidente de 06/11 o login
    // estava "ok" e a assinatura recusava chamadas: seis horas de agentes mudos
    // com a Central mostrando só um `job_dead` genérico. Aqui o aviso abre pelo
    // fato que importa — as duas credenciais recusaram —, com o erro ORIGINAL de
    // cada lado (já redigido e truncado por `normalizarErro`).
    const assinaturaQueCaiu = erroDaAssinaturaQueCaiu();
    if (assinaturaQueCaiu !== null) {
      const desfecho = await avisarIaFora(createAdminClient(), {
        organizationId: input.tenantId,
        assinatura: {
          provider: provedorQueCaiu ?? PROVEDOR_POR_ASSINATURA,
          http_status: assinaturaQueCaiu.http_status,
          error_code: assinaturaQueCaiu.error_code,
          error_message: assinaturaQueCaiu.error_message,
        },
        reserva: {
          provider: config.provider,
          http_status: falhaDaReserva.http_status,
          error_code: falhaDaReserva.error_code,
          error_message: falhaDaReserva.error_message,
        },
      }).catch(() => 'falhou' as const);
      // O memo é o que permite fechar o aviso quando uma chamada voltar a
      // passar sem pagar uma query por chamada bem-sucedida (ver
      // `organizacoesComAvisoDeIaFora`).
      if (desfecho !== 'falhou') organizacoesComAvisoDeIaFora.add(input.tenantId);
      deps.log?.error('llm: a assinatura E a reserva falharam — a IA desta empresa está fora', {
        organization_id: input.tenantId,
        purpose,
        provedor_da_assinatura: provedorQueCaiu ?? PROVEDOR_POR_ASSINATURA,
        provedor_da_reserva: config.provider,
        http_status_da_assinatura: assinaturaQueCaiu.http_status,
        erro_da_assinatura: assinaturaQueCaiu.error_message,
        http_status_da_reserva: falhaDaReserva.http_status,
        erro_da_reserva: falhaDaReserva.error_message,
        aviso_na_central: desfecho,
      });
    }
    const camposDaFalha = {
      organization_id: input.tenantId,
      purpose,
      provider: config.provider,
      model,
      origem_da_escolha: origemDaFalha,
      ...normalizarErro(err),
      // Os dois lados no log da falha final: o erro da assinatura vai em campo
      // próprio (nome legível), sem depender de ler o texto do outro lado.
      ...camposDaAssinaturaQueCaiu(),
    };
    if (!vaiParaAReservaDoModelo || reservaDoModelo === undefined || fabricaAtual === undefined) {
      deps.log?.error('llm: chamada falhou', camposDaFalha);
      // #3371: a assinatura falhou, não há reserva e a decisão é
      // `passar_para_humano`. O erro tipado nasce AQUI — depois de a falha real
      // ter virado linha em `llm_calls` —, e é o que a escolta do turno lê para
      // devolver a conversa a uma pessoa em vez de deixar o cliente calado.
      const motivoDoHandoffAgora = motivoDoHandoff();
      if (motivoDoHandoffAgora !== null) {
        deps.log?.warn("llm: assinatura sem reserva — a conversa segue para atendimento humano", {
          organization_id: input.tenantId,
          purpose,
          provider: config.provider,
          motivo: motivoDoHandoffAgora,
        });
        throw new LlmAssinaturaSemReservaError(motivoDoHandoffAgora, err);
      }
      throw err;
    }
    deps.log?.warn('llm: chamada falhou', camposDaFalha);
    // Os próximos turnos desta organização param de tentar este econômico por
    // um tempo — senão cada classificação pagaria a recusa antes da reserva.
    marcarEconomicoQueFalhou(input.tenantId, config.provider, model, Date.now());
    deps.log?.warn('llm: o modelo econômico falhou — repetindo no modelo de antes', {
      organization_id: input.tenantId,
      purpose,
      modelo_economico: model,
      modelo_de_reserva: reservaDoModelo.modelId,
    });
    model = reservaDoModelo.modelId;
    origem = reservaDoModelo.origem;
    // O único desvio de modelo que não volta ao gate: o orçamento já foi decidido para esta
    // chamada, mas o modelo mudou, e a régua do plano é sobre o modelo.
    await cobrarModeloDoPlano(entradaDoGate(config));
    startedAt = Date.now();
    try {
      result = await chamarCom(config, fabricaAtual);
    } catch (errDaReserva) {
      errDaReserva = identificarConteudoBloqueado(errDaReserva) ?? errDaReserva;
      await registrarFalha(db, {
        input,
        purpose,
        provider: config.provider,
        model,
        origem,
        latencyMs: Date.now() - startedAt,
        erro: errDaReserva,
        uso: await usoRegistravel(config, model, baseUrlDaChamadaEfetiva),
      }).catch(() => {});
      deps.log?.error('llm: chamada falhou', {
        organization_id: input.tenantId,
        purpose,
        provider: config.provider,
        model,
        origem_da_escolha: origem,
        ...normalizarErro(errDaReserva),
      });
      throw errDaReserva;
    }
  }
  const latencyMs = Date.now() - startedAt;

  // ─── UMA CHAMADA PASSOU: O EPISÓDIO "IA FORA" ACABOU (#4610) ────────────────
  //
  // Aviso que só fecha no clique de alguém vira lista que ninguém lê — mesma
  // doutrina do `canal-pausado` (#2389) e do próprio aviso da assinatura. Aqui o
  // sinal de volta é o único honesto: uma chamada de IA respondeu.
  //
  // A query é condicionada ao memo de processo (`organizacoesComAvisoDeIaFora`):
  // sem ele, TODO sucesso pagaria um `update` na Central para fechar um aviso
  // que quase nunca está aberto, no caminho quente de cada turno.
  if (organizacoesComAvisoDeIaFora.has(input.tenantId)) {
    const desfecho = await fecharAvisoDaIaForaPelaChamada(createAdminClient(), input.tenantId).catch(
      () => 'falhou' as const,
    );
    // `falhou` mantém o memo: a próxima chamada que passar tenta de novo.
    if (desfecho !== 'falhou') organizacoesComAvisoDeIaFora.delete(input.tenantId);
    deps.log?.info('llm: uma chamada voltou a passar — aviso da IA fora sincronizado', {
      organization_id: input.tenantId,
      purpose,
      desfecho,
    });
  }

  // A conta do `usage` e do custo mora em `usoECustoDaResposta` (#5019): o
  // MESMO caminho resolve a linha de sucesso e o acumulado da linha de erro.
  const { usage, decidido } = await usoECustoDaResposta(result, config, model, baseUrlDaChamadaEfetiva);
  const cost = decidido.costCents;

  // O mesmo leitor do custo: o corpo pode chegar como objeto ou como texto JSON.
  const provedorDeOrigem = (corpoComoObjeto(result.response?.body) as { provider?: unknown } | undefined)?.provider;

  // De que é feito o pedido (migration 9105): só tamanhos e o hash do prefixo.
  // Mede DEPOIS da resposta, então fica fora de `latency_ms` e não concorre com
  // o preparo do pedido; o que o modelo recebeu já saiu e não muda. Falha de
  // medição vira coluna nula com aviso — nunca derruba uma chamada já paga.
  const composicao = await medirComposicao({
    system: input.system,
    tools: input.tools,
    esquemaSemPadrao: cfg.esquemaSemPadrao,
    messages: input.messages,
  }).catch((e: unknown) => {
    deps.log?.warn('llm: composição do pedido não medida', {
      organization_id: input.tenantId,
      purpose,
      erro: String(e).slice(0, 120),
    });
    return null;
  });
  // `usage.inputTokens` é a SOMA dos passos; o 1º passo é a abertura sozinha.
  const passos = result.steps?.length || null;
  const entradaDoPrimeiroPasso = result.steps?.[0]?.usage?.inputTokens ?? null;

  const { rows } = await db.query<{ id: string }>(
    `insert into llm_calls
       (organization_id, contact_id, job_id, variant_id, purpose, provider, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_cents, latency_ms,
        status, origem_da_escolha, agent_id,
        passos, entrada_do_primeiro_passo, chars_sistema, chars_ferramentas, chars_mensagens,
        partes_de_midia, prefixo_hash, cache_write_1h_tokens, motivo_da_queda, preview_run_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'ok', $14, $15,
        $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
     returning id`,
    [
      input.tenantId,
      input.leadId ?? null,
      input.jobId ?? null,
      input.variantId ?? null,
      purpose,
      config.provider,
      model,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      cost,
      latencyMs,
      origem,
      input.agentId ?? null,
      passos,
      entradaDoPrimeiroPasso,
      composicao?.charsSistema ?? null,
      composicao?.charsFerramentas ?? null,
      composicao?.charsMensagens ?? null,
      composicao?.partesDeMidia ?? null,
      composicao?.prefixoHash ?? null,
      // #5020: a MESMA divisão que já decidiu o custo acima. Sem ela o banco só
      // tem o total, e uma auditoria não consegue provar a parcela de 1 hora.
      // Provedor sem a divisão (nenhum passo com `cache_creation`) grava nulo —
      // "não medido", nunca 0. Os outros escritores de `llm_calls` também.
      usage.cacheWrite1hTokens ?? null,
      // #6304: a linha de sucesso da queda na reserva da assinatura guarda por
      // que a assinatura saiu (`limite_de_uso`, `token_expirado`…). Nula fora
      // da queda — inclusive quando a reserva nunca foi acionada.
      motivoDaQuedaQueCaiu(),
      // #4426: na prévia, o run que guarda a pergunta e a resposta do teste.
      // Fica como ÚLTIMA coluna do INSERT: é a chave que a soma do fechamento usa.
      input.previewRunId ?? null,
    ],
  );

  // Só métricas — nunca conteúdo de mensagem (PII) nem chave.
  deps.log?.info('llm: chamada concluída', {
    organization_id: input.tenantId,
    provider: config.provider,
    model,
    purpose,
    // POR QUE este modelo, e não só QUAL: é a diferença entre um log que
    // confirma o que aconteceu e um que explica uma configuração que não
    // pegou. Vira coluna em llm_calls na frente de logs.
    origem_da_escolha: origem,
    ...(motivoDaQuedaQueCaiu() !== null ? { motivo_da_queda: motivoDaQuedaQueCaiu() } : {}),
    ...usage,
    cost_cents: cost,
    // Só quando o preço NÃO veio da tabela estática do motor: diz de qual caminho
    // saiu o número gravado, e é o que um operador procura quando pergunta "de
    // onde saiu este custo?". Modelo sem preço em lugar nenhum sai com
    // `sem_preco` — o motivo DECLARADO que a #4697 pede no lugar do nulo calado.
    ...(decidido.origem !== undefined ? { custo_origem: decidido.origem } : {}),
    // Quem atendeu de fato na OpenRouter (Anthropic, Bedrock, Vertex…): é como se
    // mede a fixação de sessão sem coluna nova. Só existe com o corpo da resposta.
    ...(typeof provedorDeOrigem === 'string' ? { provedor_de_origem: provedorDeOrigem } : {}),
    latency_ms: latencyMs,
    passos,
    entrada_do_primeiro_passo: entradaDoPrimeiroPasso,
  });
  for (const aviso of decisao.avisos) {
    deps.log?.warn('llm: configuração do ponto tem incoerência', {
      organization_id: input.tenantId,
      purpose,
      aviso,
    });
  }

  // Depois da linha em `llm_calls`: o que foi gasto fica registrado mesmo quando
  // o atendimento termina aqui.
  if (teto !== undefined && corte.jaRespondeu !== null) {
    deps.log?.warn('llm: custo máximo por atendimento atingido — laço interrompido', {
      organization_id: input.tenantId,
      purpose,
      gasto_cents: corte.gastoCents,
      teto_cents: teto.centavos,
      cliente_ja_respondido: corte.jaRespondeu,
    });
    if (!corte.jaRespondeu) throw new LlmTetoDoAtendimentoError(corte.gastoCents, teto.centavos);
  }

  return {
    result,
    ...(corte.jaRespondeu === true ? { cortadaPeloTeto: true as const } : {}),
    callId: rows[0]?.id ?? null,
    provider: config.provider,
    model,
    usage,
    costCents: cost,
    latencyMs,
    /** De onde veio a escolha — o painel lê isto para explicar cada ponto. */
    origem,
    avisos: decisao.avisos,
  };
}

/**
 * #5873 — a falha da RESERVA sobe, mas leva a da principal como `cause`.
 *
 * A fila decide a espera de 6 h lendo o erro que subiu (`deveEsperarSaldo`), e o
 * `provedorSemSaldo` percorre até quatro níveis de `cause`. Quando a reserva é
 * acionada por falta de saldo e também falha — por 5xx, por outra frase, por chave
 * errada —, sem esta costura o único erro visível seria o da reserva: um turno
 * derrubado por conta vazia deixaria de esperar a recarga, que é o desfecho que a
 * #5873 existe para consertar.
 *
 * Devolve o MESMO objeto sempre que possível: `identificarConteudoBloqueado` e
 * `normalizarErro` são `instanceof`/`statusCode` do erro da reserva, e trocá-lo
 * por um embrulho mudaria o que a aba Execuções conta. Se a `cause` já existe ou
 * o erro é selado, sobe como veio — o registro da falha não pode virar uma
 * segunda falha.
 */
function comCausaDaPrincipal(falhaDaReserva: unknown, falhaDaPrincipal: unknown): unknown {
  if (falhaDaReserva === falhaDaPrincipal) return falhaDaReserva;
  if (!(falhaDaReserva instanceof Error)) return falhaDaReserva;
  if (falhaDaReserva.cause !== undefined) return falhaDaReserva;
  try {
    Object.defineProperty(falhaDaReserva, "cause", {
      value: falhaDaPrincipal,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  } catch {
    // Erro congelado: a causa não entra, e o erro da reserva é o que sobe.
  }
  return falhaDaReserva;
}

/**
 * Classifica o erro do provedor num vocabulário nosso.
 *
 * Existe porque provedores diferentes relatam o MESMO problema de formas
 * diferentes: a mesma chave inválida vira `AI_APICallError` num, `401
 * Unauthorized` noutro e `authentication_error` num terceiro. Sem normalizar, a
 * tela de execuções mostraria três textos distintos e o operador não saberia
 * que os três são a mesma conversa — "a chave está errada".
 *
 * Os baldes são escolhidos pela AÇÃO que cada um exige de quem instalou:
 * trocar a chave, escolher outro modelo, esperar/pagar, ou aguardar o provedor.
 */
/**
 * Exportada para o diagnóstico da instalação usar a MESMA régua. Sem isto,
 * "por que o funcionário não responde" teria uma classificação própria, e as
 * duas telas dariam nomes diferentes ao mesmo erro do provedor.
 */
export function normalizarErro(err: unknown): {
  error_code: string;
  error_message: string;
  http_status: number | null;
} {
  // #6305: a regra pura (corpo da recusa, status, redação de segredo e teto)
  // mora em `erro-do-provedor.ts`; aqui entra só a metade que conhece o
  // `scrubMessage` (PII de titular), somada à redação de segredo.
  return normalizarErroDoProvedor(err, redigirMensagemDoProvedor);
}

/**
 * Tira da mensagem do provedor o que não pode aparecer numa tela: segredo e
 * dado do titular. Trunca DEPOIS de redigir — cortar antes deixaria meia chave
 * passar, e meia chave ainda identifica de quem ela é.
 *
 * Os padrões de chave (`sk-…`, `Bearer …`) vêm de `erro-do-provedor.ts` e não
 * do `lib/sentry/scrub.ts` porque lá o alvo é PII de titular; os dois se somam.
 */
export function redigirMensagemDoProvedor(bruto: string): string {
  return limitarMensagemDoProvedor(redigirTextoDoProvedor(bruto));
}

/**
 * A redação sem o teto, para quem LÊ uma linha gravada: a falha dupla da
 * assinatura (`rotuloDaFalha`) ocupa mais que o teto, e a tela mostra as duas.
 */
export function redigirTextoDoProvedor(bruto: string): string {
  return scrubMessage(redigirSegredoDoProvedor(bruto));
}

/**
 * Um lado da falha em uma linha: `assinatura: credencial_recusada (HTTP 401):
 * <mensagem>`. A mensagem já vem redigida e truncada pelo `normalizarErro`;
 * aqui só se dá NOME ao lado que falhou — sem o nome, a linha de `llm_calls`
 * lê-se como uma falha só, e aponta o lugar errado (#4610).
 */
function rotuloDaFalha(
  lado: 'assinatura' | 'reserva',
  erro: { error_code: string; error_message: string; http_status: number | null },
): string {
  return `${lado}: ${erro.error_code} (HTTP ${erro.http_status ?? 'sem status'}): ${erro.error_message}`;
}

/**
 * Grava a chamada que FALHOU, na MESMA tabela do sucesso.
 *
 * Mesma tabela de propósito: a tela de execuções conta a história de um ponto em
 * ordem, e separar erros noutra tabela faria a leitura precisar de dois lugares
 * — que é exatamente como um dos dois para de ser olhado.
 *
 * `uso` é o acumulado dos passos que TERMINARAM antes da falha (#5019): num laço
 * de ferramentas o provedor já cobrou cada passo concluído, e o SDK lança sem o
 * `usage` do turno. Sem passo terminado, os tokens ficam em zero e o custo em
 * NULL — a chamada não consumiu nada, e `null` é "não sei", nunca "de graça",
 * mesma doutrina da coluna `cost_cents`. Com passo, os valores vêm resolvidos
 * pelo mesmo caminho de custo do sucesso; o custo só fica nulo quando nenhum
 * catálogo conhece o modelo.
 */
async function registrarFalha(
  db: pg.Pool,
  d: {
    input: RastroDaChamada;
    purpose: string;
    provider: string;
    model: string;
    origem: string;
    latencyMs: number;
    erro: unknown;
    /**
     * Uso dos passos concluídos da tentativa que falhou (#5019). `undefined` nos
     * caminhos que recusam ANTES de sair byte (orçamento, endereço sem chave):
     * aí não há passo nenhum para somar.
     */
    uso?: UsoRegistravel;
    /**
     * A falha da ASSINATURA que abriu a queda, quando houve queda e a reserva
     * também falhou (#4610). `llm_calls` tem UM campo de erro — e é o texto
     * dele que a tela de Execuções mostra —, então as duas falhas entram nele
     * com o lado nomeado: `error_message` aceita os dois sem coluna nova, e o
     * `erro` da reserva continua sendo o código/status da linha (a chamada que
     * de fato encerrou o turno, com o provedor que a linha carrega).
     */
    erroDaAssinatura?: ReturnType<typeof normalizarErro> | null;
    /** Por que a assinatura caiu, quando a reserva também falhou (#6304). */
    motivoDaQueda?: MotivoDaQueda | null;
  },
): Promise<void> {
  const { error_code, error_message, http_status } = normalizarErro(d.erro);
  const erroDaAssinatura = d.erroDaAssinatura ?? null;
  const mensagemDaLinha =
    erroDaAssinatura === null
      ? error_message
      : `${rotuloDaFalha('assinatura', erroDaAssinatura)} | ${rotuloDaFalha('reserva', { error_code, error_message, http_status })}`;
  // Os tokens/custo entram como parâmetros DEPOIS dos campos de erro (ordem de
  // leitura do array preservada); os placeholders na VALUES apontam para eles.
  const uso = d.uso;
  await db.query(
    `insert into llm_calls
       (organization_id, contact_id, job_id, variant_id, purpose, provider, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_cents, latency_ms,
        status, error_code, error_message, http_status, origem_da_escolha, agent_id,
        motivo_da_queda, preview_run_id)
     values ($1, $2, $3, $4, $5, $6, $7, $15, $16, $17, $18, $19, $8, 'erro', $9, $10, $11, $12, $13, $20, $14)`,
    [
      d.input.tenantId,
      d.input.leadId ?? null,
      d.input.jobId ?? null,
      d.input.variantId ?? null,
      d.purpose,
      d.provider,
      d.model,
      d.latencyMs,
      error_code,
      mensagemDaLinha,
      http_status,
      d.origem,
      d.input.agentId ?? null,
      // #4426: a linha de RECUSA também aponta para o run de prévia. Sem isso o
      // teste que falhou (o caso em que mais se quer reler a pergunta) apareceria
      // na aba sem texto nenhum.
      d.input.previewRunId ?? null,
      uso?.inputTokens ?? 0,
      uso?.outputTokens ?? 0,
      uso?.cacheReadTokens ?? 0,
      uso?.cacheWriteTokens ?? 0,
      uso?.costCents ?? null,
      d.motivoDaQueda ?? null,
    ],
  );
}
