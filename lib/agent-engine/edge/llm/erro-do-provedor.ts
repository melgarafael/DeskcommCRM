/**
 * A RECUSA DO PROVEDOR VIRA UMA MENSAGEM ÚTIL — mesmo quando o SDK só sabe
 * dizer "Bad Request".
 *
 * O SDK monta `APICallError.message` com o `statusText` da resposta quando o
 * corpo não cabe no formato de erro que ele espera (corpo vazio, texto puro ou
 * JSON fora do schema). O corpo de verdade continua em `responseBody`, e era
 * ignorado: a instalação registrava 148 erros 400 da assinatura em 21 dias só
 * como "Bad Request", sem pista de qual recusa era (#6305).
 *
 * Este módulo reúne a parte PURA do tratamento — leitura do status e do corpo,
 * complemento da mensagem, redação de segredo e limitação de tamanho — para a
 * mesma régua valer no seam (`run-model-call`) e nas cercas rápidas de teste
 * (`vitest.cercas.ts`), sem arrastar o SDK para uma suíte `node`.
 *
 * A parte que depende do `scrubMessage` (PII de titular) fica no seam: ele
 * chama `normalizarErroDoProvedor(err, redigirMensagemDoProvedor)`, e a função
 * de redação recebida é aplicada em toda mensagem que sai daqui.
 */
import { identificarConteudoBloqueado } from './conteudo-bloqueado';

/** Teto mensal da org esgotado — runs recusados ANTES do provider (zero tokens). */
export class LlmBudgetExceededError extends Error {
  override readonly name = 'llm_budget_exceeded';
  /**
   * Veto PERMANENTE de negócio, não incidente de sistema — tentar de novo daqui
   * a um minuto dá o mesmo resultado, porque o gasto não diminui sozinho.
   *
   * Quem lê isto é a fila (`workers/agent-worker/main.ts`), para mandar o job
   * ao `cancelJob` em vez do `failJob`: sem isso, um bloqueio produz N conversas
   * × `max_attempts` tentativas e N alertas CRÍTICOS `job_dead` sem dedup,
   * afogando o único `budget_exceeded` — que é o alerta que explica. O
   * REPONTAMENTO da fila é da onda seguinte; o rótulo entra aqui, com o erro.
   */
  readonly terminal = true;
  /** `motivo` só muda no teto do PLANO (`MOTIVO_TETO_DO_PLANO`); o padrão é o do orçamento da org. */
  constructor(
    motivo = 'orçamento mensal de IA da organização atingido — chamada recusada antes de sair byte para o provedor; ajuste o teto em Uso de IA › Orçamento, desligue a proteção, ou aguarde a virada do mês (agent_inbox_items kind=budget_exceeded)',
  ) {
    super(motivo);
  }
}

/** O que a tela diz desta parada (Execuções e o teste do agente). */
export const FRASE_DO_LIMITE_POR_ATENDIMENTO =
  'A IA parou porque este atendimento chegou ao custo máximo definido no agente. Ajuste o limite em Freios de segurança, na tela do agente.';

/**
 * O atendimento chegou ao "Custo máximo por atendimento" da versão publicada
 * (`ai_agent_versions.cost_budget_cents`) sem que o cliente tivesse resposta.
 *
 * É um `LlmBudgetExceededError` de propósito: quem já trata teto de gasto — os
 * classificadores que deixam subir, a escolta que passa a conversa para uma
 * pessoa, a fila que não re-tenta — trata este igual, sem lista nova a manter.
 */
export class LlmTetoDoAtendimentoError extends LlmBudgetExceededError {
  constructor(
    readonly gastoCents: number,
    readonly tetoCents: number,
  ) {
    super(
      `custo máximo por atendimento atingido (${gastoCents.toFixed(2)} de ${tetoCents} centavos de dólar) — a IA parou neste atendimento; ajuste o limite em Freios de segurança, na tela do agente`,
    );
  }
}

/**
 * Modelo fora do plano da empresa com a chave da INSTALAÇÃO: a chamada é recusada antes de sair
 * byte (`lib/ai/modelos-do-plano/regra.ts`, `modeloDoPlanoNaExecucao`).
 *
 * Herda do orçamento pelo ENCANAMENTO: `terminal` (a fila cancela em vez de repetir) e a escolta
 * de handoff do turno. Os TEXTOS não são os do orçamento: cada superfície que escreve frase casa
 * esta classe ANTES da do pai, porque "suba o limite" não resolve nada aqui.
 */
export class LlmModeloForaDoPlanoError extends LlmBudgetExceededError {
  constructor() {
    super(
      'o modelo escolhido não está incluído no plano desta empresa, e fora do plano um modelo só roda com a chave da própria empresa — escolha um modelo incluído em Agente de IA › Provedores, cadastre e valide a chave da empresa em IA › Credenciais, ou peça a quem administra o servidor para liberar o modelo no plano dela',
    );
  }
}

/**
 * Endereço próprio escolhido pela ORGANIZAÇÃO + chave da INSTALAÇÃO: a chamada
 * é recusada antes de sair byte (decisão 22-a do dono do produto).
 *
 * A mensagem é a instrução, numa linha só, porque é ela que chega a quem opera
 * por três caminhos: a tela de Execuções (via `llm_calls.error_message`), o
 * ensaio do agente (que mostra o erro na tela) e o `job_dead` da fila, que
 * guarda a primeira linha de `last_error` no corpo do aviso.
 *
 * NÃO é `terminal`, e isso é escolha: `terminal` manda a fila cancelar o job
 * sem retry, e a fila só pode fazer isso com segurança porque o orçamento tem
 * a escolta de handoff em `runAgentTurn` — este erro não tem. Sem a escolta, o
 * job cancelado deixaria a conversa sem resposta e sem ninguém. Como erro
 * comum, ele segue o mesmo caminho dos irmãos de configuração
 * (`LlmNotConfiguredError`, `LlmModelNotEnabledError`): a fila tenta de novo
 * com espera crescente — quem corrigir a configuração nesse intervalo tem a
 * conversa respondida — e, esgotadas as tentativas, o `job_dead` leva esta
 * frase como motivo.
 */
export class LlmEnderecoExigeChaveDaEmpresaError extends Error {
  override readonly name = 'llm_endereco_exige_chave_da_empresa';
  constructor() {
    super(
      'o endereço de IA configurado para esta empresa só é usado com a chave dela, e ela não tem chave cadastrada para este provedor — a chave da instalação não é enviada a endereço escolhido pela empresa; cadastre a chave da empresa em Agente de IA › Provedores, ou tire o endereço próprio para voltar ao provedor padrão da instalação',
    );
  }
}

/**
 * O status HTTP de uma falha do provedor, inclusive quando ela chega EMBRULHADA.
 *
 * O `generateText` tenta de novo sozinho (`maxRetries`, padrão 2) as falhas
 * retentáveis — justamente 429 e 5xx — e, ao desistir, lança um `RetryError`
 * SEM `statusCode`: o status mora em `lastError` (e em `errors[]`). Ler só o
 * topo devolvia `null` para cota e provedor fora, e com isso a reserva de
 * modelo configurada nunca assumia nesses dois casos (prova de tela do #4617)
 * e a tela de Execuções mostrava 503 como "erro desconhecido".
 */
export function statusHttpDoErro(err: unknown, profundidade = 0): number | null {
  if (!err || typeof err !== 'object' || profundidade > 3) return null;
  const e = err as {
    statusCode?: unknown;
    status?: unknown;
    lastError?: unknown;
    errors?: unknown;
    cause?: unknown;
  };
  if (typeof e.statusCode === 'number') return e.statusCode;
  if (typeof e.status === 'number') return e.status;
  if (e.lastError) return statusHttpDoErro(e.lastError, profundidade + 1);
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    return statusHttpDoErro(e.errors[e.errors.length - 1], profundidade + 1);
  }
  if (e.cause) return statusHttpDoErro(e.cause, profundidade + 1);
  return null;
}

/**
 * Texto do status HTTP como o fetch/undici o entrega em `Response.statusText`.
 * O SDK copia esse texto para `APICallError.message` quando não consegue ler o
 * corpo no schema dele — é o "Bad Request" que escondia o corpo real (#6305).
 */
const TEXTO_DO_STATUS: Readonly<Record<number, string>> = {
  400: 'bad request',
  401: 'unauthorized',
  402: 'payment required',
  403: 'forbidden',
  404: 'not found',
  405: 'method not allowed',
  408: 'request timeout',
  409: 'conflict',
  413: 'payload too large',
  415: 'unsupported media type',
  422: 'unprocessable entity',
  429: 'too many requests',
  500: 'internal server error',
  501: 'not implemented',
  502: 'bad gateway',
  503: 'service unavailable',
  504: 'gateway timeout',
};

/** Prefixos que o SDK põe antes do texto do último erro em `RetryError`. */
function semPrefixoDeEmbrulho(mensagem: string): string {
  return mensagem
    .trim()
    .replace(/^ai_apicallerror:\s*/i, '')
    .replace(/^failed after \d+ attempts\.?\s*(?:last error:\s*)?/i, '')
    .trim();
}

/**
 * A mensagem é só o texto do status? Vazio também conta: sem statusText o SDK
 * monta `message: ""`, e o corpo é a única informação disponível.
 */
function mensagemESoTextoDoStatus(mensagem: string, status: number | null): boolean {
  const texto = semPrefixoDeEmbrulho(mensagem).toLowerCase();
  if (texto === '') return true;
  if (status === null) return false;
  return texto === TEXTO_DO_STATUS[status];
}

/**
 * O corpo da recusa, inclusive quando o SDK o guarda um nível abaixo
 * (`RetryError.errors[]`/`lastError`/`cause`). Percorre na mesma ordem em que
 * `statusHttpDoErro` acha o status, para corpo e status virem do mesmo erro.
 */
export function corpoDaRecusa(err: unknown, profundidade = 0): string | null {
  if (!err || typeof err !== 'object' || profundidade > 4) return null;
  const e = err as {
    responseBody?: unknown;
    lastError?: unknown;
    errors?: unknown;
    cause?: unknown;
    value?: unknown;
    body?: unknown;
    data?: unknown;
    response?: unknown;
  };
  if (e.responseBody !== undefined && e.responseBody !== null) {
    if (typeof e.responseBody === 'string') {
      const corpo = e.responseBody.trim();
      if (corpo !== '') return corpo;
    } else if (typeof e.responseBody === 'object') {
      try {
        const corpo = JSON.stringify(e.responseBody);
        if (corpo && corpo !== '{}') return corpo;
      } catch {
        // corpo circular/infinito: não há texto seguro para gravar
      }
    }
  }
  for (const chave of ['lastError', 'value', 'body', 'data', 'response', 'cause'] as const) {
    if (e[chave] !== undefined && e[chave] !== null) {
      const corpo = corpoDaRecusa(e[chave], profundidade + 1);
      if (corpo !== null) return corpo;
    }
  }
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    for (let i = e.errors.length - 1; i >= 0; i -= 1) {
      const corpo = corpoDaRecusa(e.errors[i], profundidade + 1);
      if (corpo !== null) return corpo;
    }
  }
  return null;
}

/**
 * Completa a mensagem com o corpo quando o texto do status não explica nada:
 * `Bad Request: {"erro": ...}`. Nos demais casos a mensagem já traz o motivo e
 * o corpo não é anexado, para não duplicar payload nem estourar o truncamento.
 */
function completarMensagemComCorpo(err: unknown, mensagem: string, status: number | null): string {
  if (!mensagemESoTextoDoStatus(mensagem, status)) return mensagem;
  const corpo = corpoDaRecusa(err);
  if (corpo === null) return mensagem;
  const limpa = semPrefixoDeEmbrulho(mensagem);
  return limpa === '' ? corpo : `${limpa}: ${corpo}`;
}

/** Tamanho máximo da mensagem do provedor que vai para `llm_calls`/tela. */
export const TAMANHO_MAXIMO_DA_MENSAGEM_DO_PROVEDOR = 500;

/** Trunca depois de redigir — cortar antes deixaria meia chave passar. */
export function limitarMensagemDoProvedor(bruto: string): string {
  return bruto.slice(0, TAMANHO_MAXIMO_DA_MENSAGEM_DO_PROVEDOR);
}

/**
 * Tira da mensagem do provedor o que não pode aparecer numa tela: os segredos
 * das chaves conhecidas. O `scrubMessage` (PII de titular) entra por fora, no
 * seam, para este módulo continuar puro; o resultado dos dois é o mesmo de
 * antes, e os padrões vivem aqui porque é esta a régua compartilhada.
 */
export function redigirSegredoDoProvedor(bruto: string): string {
  return (
    bruto
      // Chaves de API dos provedores que este produto fala: `sk-ant-…`,
      // `sk-or-v1-…`, `sk-proj-…`, `sk-…`, e as do Google (`AIza…`).
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[CHAVE]')
      .replace(/\bAIza[A-Za-z0-9_-]{10,}/g, '[CHAVE]')
      // A do Jev (`apikey_<hex>_<hex>`), que não tem `sk-` e aparece solta.
      .replace(/\bapikey_[A-Za-z0-9_]{16,}/g, '[CHAVE]')
      // O header inteiro, em qualquer caixa, com ou sem `Authorization:` na
      // frente — é assim que ele costuma aparecer ecoado num corpo de erro.
      .replace(/\b[Bb]earer\s+[A-Za-z0-9._-]{8,}/g, 'Bearer [CHAVE]')
      .replace(/\b(x-api-key|api[-_]?key|authorization)\b\s*[:=]\s*\S+/gi, '$1: [CHAVE]')
  );
}

export type ErroNormalizado = {
  error_code: string;
  error_message: string;
  http_status: number | null;
};

/**
 * Classifica o erro do provedor e prepara a mensagem que será gravada.
 *
 * Recebe a função de redação porque a produção soma `redigirSegredoDoProvedor`
 * com o `scrubMessage` (PII de titular), e este módulo permanece sem dependência
 * do scrubbing para rodar na suíte rápida.
 */
export function normalizarErroDoProvedor(
  err: unknown,
  redigirMensagem: (texto: string) => string,
): ErroNormalizado {
  const bloqueio = identificarConteudoBloqueado(err);
  if (bloqueio) {
    return {
      error_code: 'conteudo_bloqueado',
      error_message: bloqueio.message,
      http_status: bloqueio.statusCode ?? null,
    };
  }
  const bruto = err instanceof Error ? err.message : String(err);
  const status = statusHttpDoErro(err);
  // #6305: quando o SDK só repete o texto do status, o corpo da recusa é o que
  // explica a falha. A mensagem completa (já sem o embrulho do RetryError) segue
  // para a classificação e para o registro; a redação só acontece na saída.
  const completo = completarMensagemComCorpo(err, bruto, status);

  // O único erro deste seam que NÃO vem do provedor: a recusa é NOSSA, e é
  // deliberada. Casada pela CLASSE e não por regex, porque aqui não há três
  // grafias de fornecedor para reconciliar — há um objeto que nós mesmos
  // construímos. Sem este ramo a tela de Execuções mostraria "Não conseguimos
  // classificar esta falha" no caso mais bem explicado do produto.
  if (err instanceof LlmTetoDoAtendimentoError) {
    return { error_code: 'limite_por_atendimento', error_message: redigirMensagem(bruto), http_status: null };
  }
  // Antes do pai: herda dele o encanamento, não a frase.
  if (err instanceof LlmModeloForaDoPlanoError) {
    return { error_code: 'modelo_fora_do_plano', error_message: redigirMensagem(bruto), http_status: null };
  }
  if (err instanceof LlmBudgetExceededError) {
    return { error_code: 'orcamento_esgotado', error_message: redigirMensagem(bruto), http_status: null };
  }
  // A outra recusa nossa: endereço da empresa com a chave da instalação.
  if (err instanceof LlmEnderecoExigeChaveDaEmpresaError) {
    return {
      error_code: 'endereco_exige_chave_da_empresa',
      error_message: redigirMensagem(bruto),
      http_status: null,
    };
  }

  let codigo = 'erro_desconhecido';
  if (status === 401 || status === 403 || /unauthor|invalid.*api.?key|authentication|incorrect api key/i.test(completo)) {
    codigo = 'credencial_recusada';
  } else if (status === 404 || /model.*not.*found|does not exist/i.test(completo)) {
    codigo = 'modelo_inexistente';
  } else if (status === 429 || /rate.?limit|quota|insufficient.*credit|credit balance is too low|no credits remaining/i.test(completo)) {
    // A Anthropic diz "sem crédito" com 400 ("Your credit balance is too low…"),
    // o mesmo status de um pedido malformado — só a frase distingue. Sem ela a
    // tela de Execuções mostrava "erro desconhecido" no caso mais fácil de
    // resolver (recarregar). A espera pela recarga é da fila: `espera-de-saldo.ts`.
    codigo = 'limite_ou_saldo';
  } else if ((status !== null && status >= 500) || /timeout|ECONNREFUSED|fetch failed|network/i.test(completo)) {
    codigo = 'provedor_indisponivel';
  } else if (/tool|function.?call/i.test(completo)) {
    codigo = 'modelo_sem_ferramentas';
  }

  return {
    error_code: codigo,
    // Redigida E truncada. O comentário anterior dizia "sem
    // prompt/resposta/chave" e o único tratamento era o `slice` — a garantia
    // estava escrita e não existia, que é pior que não existir e ninguém
    // achar que existe.
    //
    // A mensagem crua do provedor vai para `llm_calls.error_message`, sai no
    // JSON de `GET /api/v1/ai/runs` e é renderizada na tela de Execuções para
    // qualquer `manager` da organização. Um endpoint OpenAI-compatível
    // apontado por `base_url` — caminho que o painel de provedores abre — pode
    // ecoar no corpo de erro o header de autorização ou o prompt recebido.
    error_message: redigirMensagem(completo),
    http_status: typeof status === 'number' ? status : null,
  };
}
