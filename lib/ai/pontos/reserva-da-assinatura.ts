/**
 * A RESERVA DO PROVEDOR POR ASSINATURA — a política da queda, antes do fluxo.
 *
 * A issue #1639 pede um provedor a mais: conversar com a OpenAI pela ASSINATURA
 * do ChatGPT (o mesmo login do Codex), cobrada por janela de uso, com a CHAVE DE
 * API da organização como RESERVA. O caminho por chave não é substituído: ele é
 * o degrau de baixo, e os provedores de hoje seguem byte a byte como estão.
 *
 * Três decisões de produto dessa issue ainda estão ABERTAS — o próprio corpo as
 * lista como perguntas ao mantenedor: como o login do Codex é obtido, guardado e
 * renovado; onde mora o token cifrado (mesma tabela das chaves ou tabela própria);
 * e se o provedor nasce desligado, liberado por variável de ambiente. Nada disso
 * se resolve adivinhando, e nada disso é pré-requisito do que está aqui.
 *
 * Porque a issue é LITERAL em um ponto, e é este: o item 3 — "quando a assinatura
 * devolve limite de uso, token expirado ou erro de autorização, a chamada cai
 * para a chave de API da organização (se existir) e o painel registra a troca.
 * Sem chave de reserva, o agente passa a conversa para um humano em vez de ficar
 * calado". Este módulo é exatamente essa decisão, e só ela.
 *
 * ## Por que a política vem separada do fluxo
 *
 *  - **Ela não depende de nenhuma das três perguntas.** A assinatura pode ser
 *    conectada por OAuth com PKCE ou por código de dispositivo, com o token em
 *    qualquer uma das duas tabelas, ligada ou desligada por ambiente: o que fazer
 *    DEPOIS de uma chamada falhar é o mesmo em todos os desenhos.
 *  - **É onde errar dói.** Uma queda mal classificada não devolve "erro": ela
 *    troca a conta da empresa errada, manda o mesmo corpo recusado para outra
 *    credencial, ou deixa o cliente sem resposta. É o ponto que a issue pede
 *    testado ("testes cobrindo o caminho novo e o fallback"), e é testável sem
 *    rede, sem token e sem banco.
 *
 * ## A queda é assimétrica, de propósito
 *
 * Vai da ASSINATURA para a CHAVE, nunca o contrário: `provedorDeReserva` devolve
 * `null` para todo provedor que não é o da assinatura — inclusive `openai`, que é
 * quem RECEBE a queda. É o que garante por construção, e não por cuidado, que
 * "nada dos provedores nativos muda de comportamento": quem não tem reserva não
 * tem por onde cair.
 *
 * ## O que este módulo NÃO faz
 *
 * Não fala com a OpenAI, não lê nem guarda token, não escolhe modelo, não grava
 * linha de auditoria e não conhece tela. Quem executar a queda é o caminho do
 * agente, e ele entra quando as perguntas abertas da issue forem respondidas —
 * até lá este arquivo é a metade decidida, e não uma configuração que promete o
 * que ainda não existe.
 *
 * ## O 400 que não é erro nosso (#3371, fatias 1 e 2)
 *
 * O ChatGPT por assinatura devolve a janela de uso estourada como HTTP 400 com
 * `The ChatGPT user has reached their Subscription Sharing usage limit` — o
 * MESMO status de um payload malformado. Classificar só pelo status tratava
 * este caso como erro nosso: a reserva não era tentada e, sem reserva, o turno
 * morria em silêncio (o agente ficou ~30 minutos sem responder, em 23/10/2026).
 * Duas decisões fecham o buraco, e só elas: o CORPO da recusa é lido quando o
 * status não basta (um 400 que diz "usage limit" é `limite_de_uso`), e toda
 * falha da assinatura sem reserva vira `passar_para_humano` — inclusive o
 * `erro_de_pedido`, que continua NÃO caindo para a reserva (o mesmo corpo seria
 * recusado de novo lá). Aviso na tela e auto-renovação da janela continuam fora
 * deste módulo; a reserva para OUTRO provedor, configurada, entra mais abaixo
 * (#4600) — sem tocar em nenhuma linha da política acima.
 *
 * `passar_para_humano` é a DECISÃO; quem a executa ainda não existe:
 * `run-model-call` só age em `tentar_reserva` e relança o resto (#3371 segue
 * aberta para essa fiação).
 */

/**
 * O id proposto no corpo da issue ("um provedor novo, `openai-assinatura`, ao
 * lado dos que já existem"). Não é um dos ids nativos e não reaproveita `openai`:
 * a credencial de um não vale para o outro, e a reserva depende de serem dois.
 */
// O vocabulário mora em `./provedores.ts` (é dele que a união de provedores
// com chave deriva); reexportado aqui para quem já importava de onde a política nasceu.
import { FRASES_DE_SEM_SALDO } from "@/lib/agent-engine/queue/frases-de-sem-saldo";

import { PROVEDOR_POR_ASSINATURA } from "./provedores";

export { PROVEDOR_POR_ASSINATURA };

/**
 * A chave de API da MESMA OpenAI é a reserva (item 3). Poderia ser outro
 * provedor; a issue escolheu este, e a escolha tem consequência prática: quando a
 * queda acontece, o prompt, as ferramentas e o modelo já vinham no formato da
 * OpenAI, então nada precisa ser traduzido no meio do turno.
 */
export const PROVEDOR_DE_RESERVA_DA_ASSINATURA = "openai";

const RESERVA_POR_ASSINATURA: Readonly<Record<string, string>> = {
  [PROVEDOR_POR_ASSINATURA]: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
};

/**
 * Para onde este provedor cai — `null` quando ele não é o provedor por
 * assinatura. Só o id da assinatura tem reserva: os nativos (e o personalizado)
 * devolvem `null` e seguem com o desfecho de sempre.
 */
export function provedorDeReserva(provider: string): string | null {
  return RESERVA_POR_ASSINATURA[provider] ?? null;
}

/**
 * O que aconteceu, na linguagem do produto — não o status cru.
 *
 * São seis porque os seis levam a lugares diferentes: os quatro primeiros
 * justificam a queda (a credencial da assinatura é o problema, não a chamada); o
 * quinto diz que o pedido está errado, e nele cair para a outra credencial
 * mandaria o MESMO corpo recusado para a chave da empresa — gastando duas
 * chamadas para colher dois erros, e escondendo de quem opera a informação de que
 * o defeito é nosso. O sexto é a rede: ninguém chegou a julgar nada.
 */
export type MotivoDaQueda =
  /**
   * Janela de uso da assinatura estourada (429, ou 402 de crédito esgotado — e
   * o 400 do ChatGPT que diz "Subscription Sharing usage limit", #3371).
   */
  | "limite_de_uso"
  /** O token do login venceu e precisa ser renovado (401/403 com sinal de expiração). */
  | "token_expirado"
  /** A assinatura recusou a credencial sem dizer que ela venceu (401/403). */
  | "sem_autorizacao"
  /** A assinatura respondeu 5xx: a reserva existe para não deixar o cliente sem resposta. */
  | "falha_do_provedor"
  /** O pedido está errado (400 de payload, 404 de rota, 422 de parâmetro): o defeito é nosso. */
  | "erro_de_pedido"
  /** Não houve resposta (rede, DNS, timeout): a assinatura não chegou a julgar a credencial. */
  | "rede";

/**
 * A frase de gente de cada motivo da queda (#6304). A chave é o código que
 * `llm_calls.motivo_da_queda` guarda; a tela de Execuções traduz esta frase.
 */
export const FRASE_DO_MOTIVO_DA_QUEDA = {
  limite_de_uso: "A assinatura atingiu o limite de uso",
  token_expirado: "O login da assinatura expirou",
  sem_autorizacao: "A assinatura recusou a autorização",
  falha_do_provedor: "A assinatura respondeu com erro de servidor",
  erro_de_pedido: "A assinatura recusou o pedido",
  rede: "A assinatura não respondeu (falha de rede)",
} satisfies Record<MotivoDaQueda, string>;

export function fraseDoMotivoDaQueda(motivo: string | null | undefined): string | null {
  if (!motivo) return null;
  return FRASE_DO_MOTIVO_DA_QUEDA[motivo as MotivoDaQueda] ?? null;
}

/** Sinais de expiração no que o provedor devolveu. Comparados em caixa baixa. */
const SINAIS_DE_EXPIRACAO: readonly RegExp[] = [
  /expir/, // expired / expiration / expirado / expirou
  /invalid_grant/,
  /vencid/,
];

/**
 * Sinais de janela de uso estourada no corpo da recusa (#3371).
 *
 * Existe porque o ChatGPT por assinatura devolve a cota esgotada como HTTP 400
 * ("The ChatGPT user has reached their Subscription Sharing usage limit. Ask the
 * user to try again after their usage limit resets or use an API key instead.")
 * — o mesmo status de um payload malformado —, e só a frase distingue os dois.
 *
 * O casamento é ANCORADO na frase do produto, não em "usage limit" solto: um
 * `usage limit` qualquer aparece em provedor OpenRouter-compatível, em aviso de
 * workspace e em texto de configuração, e tratar esses 400 como cota estouraria
 * duas coisas de uma vez — gastaria a reserva com o MESMO corpo recusado e
 * esconderia o defeito do pedido de quem opera. As duas frases abaixo são as da
 * mensagem inteira, inclusive a cauda que sobra quando o corpo vem cortado.
 * Comparadas em caixa baixa, com `\s+` no lugar do espaço: o corpo pode chegar
 * com quebra de linha no meio.
 */
const SINAIS_DE_LIMITE_DE_USO_DA_ASSINATURA: readonly RegExp[] = [
  /chatgpt user has reached their subscription sharing\s+usage limit/,
  /ask the user to try again after their usage limit\s+resets/,
];

/** O corpo diz que a ASSINATURA estourou a janela de uso? (ancorado, caixa baixa.) */
function corpoDizLimiteDaAssinatura(detalhe: string | null | undefined): boolean {
  const texto = (detalhe ?? "").toLowerCase();
  return SINAIS_DE_LIMITE_DE_USO_DA_ASSINATURA.some((sinal) => sinal.test(texto));
}

/**
 * Traduz o desfecho de uma chamada da assinatura em motivo de queda.
 *
 * `status` é o HTTP; `null` significa que não houve resposta (exceção de rede,
 * timeout, endereço inalcançável) — o caso em que o token não foi julgado por
 * ninguém. `detalhe` é o texto que o provedor devolveu, usado SÓ onde o status
 * não basta: separar "expirado" de "não autorizado" (os dois chegam como 401, e
 * o tratamento é diferente — um pede renovação do login, o outro pede
 * reconexão/assinatura ativa) e separar o limite de uso do payload errado (os
 * dois chegam como 400, e tratar o primeiro como nosso calou o agente por ~30
 * minutos em 23/10/2026 — #3371).
 *
 * Devolve `null` SÓ quando não houve falha — status 2xx/3xx, e quem chamou
 * segue com o desfecho normal. Todo o resto vira motivo: o 4xx que não é
 * de credencial vira `erro_de_pedido` (a recusa é do nosso pedido), e a falta de
 * resposta vira `rede`. O detalhe nunca é guardado nem devolvido: pode carregar
 * material da credencial.
 */
export function classificarFalhaDaAssinatura(
  status: number | null,
  detalhe?: string | null,
): MotivoDaQueda | null {
  if (status === null) return "rede";
  if (status === 429 || status === 402) return "limite_de_uso";
  if (status === 401 || status === 403) {
    const texto = (detalhe ?? "").toLowerCase();
    return SINAIS_DE_EXPIRACAO.some((sinal) => sinal.test(texto))
      ? "token_expirado"
      : "sem_autorizacao";
  }
  if (status >= 500) return "falha_do_provedor";
  if (status >= 400) {
    // O 4xx que não é de credencial: só o 400 do ChatGPT por assinatura tem
    // significado próprio no corpo (#3371). Nos demais o status já é o defeito
    // nosso, e um 422/404 não vira cota por causa de uma palavra.
    return status === 400 && corpoDizLimiteDaAssinatura(detalhe)
      ? "limite_de_uso"
      : "erro_de_pedido";
  }
  return null;
}

/** A chamada cai para a chave de API da organização — a reserva existe. */
export interface QuedaParaAReserva {
  acao: "tentar_reserva";
  /** Quem atende a chamada agora: o provedor cuja chave já está cadastrada. */
  provedorDeReserva: string;
  motivo: MotivoDaQueda;
}

/** Não há para onde cair: a conversa vai para um humano, com o motivo. */
export interface PassarParaHumano {
  acao: "passar_para_humano";
  motivo: MotivoDaQueda;
}

export type DecisaoDaQueda = QuedaParaAReserva | PassarParaHumano;

/**
 * A decisão do item 3, em uma função pura: aconteceu (`motivo`) e existe reserva
 * (`temChaveDeReserva`) → cai; aconteceu e não existe → humano; não aconteceu
 * (`motivo === null`) → `null`, e quem chamou segue com o desfecho normal.
 *
 * A ÚNICA queda que a excepciona é `erro_de_pedido` com reserva: o corpo
 * recusado seria recusado de novo pela outra credencial, gastando duas chamadas
 * para colher dois erros. SEM reserva, porém, o erro de pedido passa para o
 * humano como os demais (#3371, item 3): a falha — nossa ou da assinatura — não
 * pode virar silêncio. (É a DECISÃO; hoje `run-model-call` só executa
 * `tentar_reserva` e relança o resto: a passagem para humano sem reserva segue
 * pendente na #3371.)
 *
 * "Passar para um humano" é decisão de produto já tomada na issue: sem chave de
 * reserva o agente não pode ficar calado. O TEXTO que o atendente lê não mora
 * aqui (é tela, e tela tem i18n) — o que sai daqui é o motivo, e é ele que o
 * chamador registra no painel para explicar a troca.
 */
export function decidirQuedaDaAssinatura(entrada: {
  motivo: MotivoDaQueda | null;
  temChaveDeReserva: boolean;
}): DecisaoDaQueda | null {
  const { motivo } = entrada;
  if (motivo === null) return null;
  if (entrada.temChaveDeReserva) {
    if (motivo === "erro_de_pedido") return null;
    return {
      acao: "tentar_reserva",
      provedorDeReserva: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      motivo,
    };
  }
  return { acao: "passar_para_humano", motivo };
}

/**
 * O atalho que o caminho da chamada usa: junta "de quem era a chamada" com o
 * desfecho e devolve a decisão — ou `null` quando não é assunto deste provedor.
 *
 * O primeiro freio é o provedor: nativo que falhou continua falhando como
 * sempre. Sem essa guarda, um 401 da Anthropic cairia para a chave da OpenAI e a
 * conta de uma empresa pagaria a chamada de outra configuração.
 */
export function decidirQuedaDoProvedor(entrada: {
  provider: string;
  status: number | null;
  detalhe?: string | null;
  temChaveDeReserva: boolean;
}): DecisaoDaQueda | null {
  if (provedorDeReserva(entrada.provider) === null) return null;
  return decidirQuedaDaAssinatura({
    motivo: classificarFalhaDaAssinatura(entrada.status, entrada.detalhe),
    temChaveDeReserva: entrada.temChaveDeReserva,
  });
}

/**
 * ─── A RESERVA DE MODELO CONFIGURÁVEL (#4600) ────────────────────────────────
 *
 * A política acima só sabe cair de UM provedor para outro FIXO: o da assinatura.
 * Com provedor personalizado, OpenRouter, DeepSeek e afins não havia degrau
 * nenhum — cota estourada (429), 5xx ou tempo esgotado derrubavam o turno e o
 * cliente ficava sem resposta até a cota voltar.
 *
 * O que muda: a reserva deixa de ser um mapa fixo e passa a ser CONFIGURAÇÃO —
 * a versão publicada do agente aponta um par (provedor, modelo) de reserva, de
 * qualquer provedor já cadastrado na instalação. Quem NÃO configura nada não
 * ganha degrau nenhum: `reserva` ausente devolve `null` e o desfecho é o de hoje,
 * byte a byte — inclusive o caminho da assinatura, que continua sendo o primeiro
 * tentado, com a política de `decidirQuedaDoProvedor` intacta acima.
 *
 * A régua é mais ESTREITA que a da assinatura, de propósito: só `cota` (429),
 * `falha_do_provedor` (5xx) e `tempo_esgotado` (sem resposta, com sinal de
 * timeout). Erro de pedido (400/422) NUNCA cai — o mesmo corpo seria recusado de
 * novo na reserva, gastando duas chamadas para colher dois erros e escondendo de
 * quem opera que o defeito é nosso. Credencial recusada (401/403) também não
 * cai: é configuração de chave, não indisponibilidade do provedor.
 *
 * A exceção é `sem_saldo` (#5873): a conta vazia NÃO é defeito do pedido, e a
 * Anthropic a sinaliza com **400** — o mesmo status de um corpo malformado. Por
 * isso o 400 é o único status em que a decisão sai do MOTIVO no corpo (as
 * `FRASES_DE_SEM_SALDO` da fila) e não do número; um 400 sem essas frases segue
 * sem cair, byte a byte como antes.
 *
 * E é UMA tentativa: `jaCaiuParaAReserva` fecha a porta da segunda. Não há laço
 * neste arquivo, e a função recusa a segunda tentativa mesmo que um chamador
 * futuro tente fazê-la.
 */

/** O degrau configurado: qualquer provedor cadastrado, com o modelo dele. */
export interface ReservaDeModeloConfigurada {
  provider: string;
  model: string;
}

/**
 * Por que a chamada principal caiu — só os motivos que não são culpa do pedido.
 *
 * `sem_saldo` (#5873) é o único que o STATUS não identifica: a Anthropic devolve
 * 400 para conta vazia, o mesmo 400 de um corpo malformado. Quem o reconhece é a
 * frase do corpo, não o número.
 */
export type MotivoDaQuedaDoModelo = "cota" | "falha_do_provedor" | "tempo_esgotado" | "sem_saldo";

/** A reserva configurada existe e vai atender a chamada — uma vez. */
export interface QuedaParaAReservaDoModelo {
  acao: "tentar_reserva_do_modelo";
  provedorDeReserva: string;
  modeloDeReserva: string;
  motivo: MotivoDaQuedaDoModelo;
}

/**
 * Sinais de TEMPO ESGOTADO na mensagem do erro. Só valem quando não houve
 * resposta (status nulo): com status, o número já decide. Comparados em caixa
 * baixa.
 */
const SINAIS_DE_TEMPO_ESGOTADO: readonly RegExp[] = [
  /timed? ?out/, // timeout / timed out / time out
  /etimedout/,
  /deadline exceeded/,
  /aborted due to timeout/,
];

/** A mensagem do erro diz que o tempo esgotou? (status nulo, sem resposta.) */
export function estourouOTempo(detalhe?: string | null): boolean {
  const texto = (detalhe ?? "").toLowerCase();
  return SINAIS_DE_TEMPO_ESGOTADO.some((sinal) => sinal.test(texto));
}

/**
 * A mensagem do erro diz que a CONTA ESTÁ SEM SALDO? (#5873)
 *
 * Lê as mesmas `FRASES_DE_SEM_SALDO` que a fila (`espera-de-saldo.ts`) e a faixa
 * de saldo do topo do app (`saude-do-saldo.ts`) usam — uma lista só, senão a
 * reserva, a espera e a faixa divergem na primeira grafia nova (foi o que
 * aconteceu com o "exceeded your current quota" na triagem do #5312).
 */
export function temSinalDeSemSaldo(detalhe?: string | null): boolean {
  const texto = detalhe ?? "";
  return FRASES_DE_SEM_SALDO.some((frase) => frase.padrao.test(texto));
}

/**
 * Traduz o desfecho da chamada principal em motivo de queda para a reserva
 * CONFIGURADA. Devolve `null` para tudo que não está na régua — e é essa
 * estreiteza que impede o corpo recusado de viajar para outra credencial.
 *
 * ## Por que o STATUS sozinho não basta (#5873)
 *
 * A Anthropic responde **400** tanto para conta sem saldo (`invalid_request_error`
 * com "Your credit balance is too low…") quanto para um corpo que nós montamos
 * errado. Um 400 de corpo inválido reenviado para a reserva é retry em cima de
 * um pedido que VAI ser recusado de novo — a troca de credencial não conserta o
 * payload, e o operador ainda perde a explicação do defeito. Já a conta vazia é
 * o caso para o qual o degrau existe: o pedido está certo, a credencial é que
 * não paga. Como o status é o MESMO, quem decide é o MOTIVO no corpo.
 *
 * A leitura do corpo vale só onde o status não tem significado próprio: `400` e
 * o erro SEM status (o SDK embrulhado perde o número, mas não a frase). `429`
 * (cota), `5xx` (servidor), `401/403` (credencial), `402` (crédito da assinatura,
 * decisão separada) e `422` (payload) continuam decididos pelo status, byte a
 * byte como antes.
 */
export function classificarFalhaDaReservaDoModelo(entrada: {
  status: number | null;
  detalhe?: string | null;
  /**
   * O corpo já foi reconhecido como falta de saldo por quem tem o OBJETO do erro
   * (`provedorSemSaldo`, que percorre a `cause`). Existe porque `detalhe` é só a
   * mensagem do topo: com o erro embrulhado, a frase pode morar um nível abaixo.
   */
  semSaldo?: boolean;
}): MotivoDaQuedaDoModelo | null {
  const { status } = entrada;
  const corpoDizSemSaldo = entrada.semSaldo === true || temSinalDeSemSaldo(entrada.detalhe);
  // ANTES do status, e só nos dois casos ambíguos: o 400 da Anthropic e o erro
  // que perdeu o número no caminho. Para 429/5xx/401/402/403/422 nada muda.
  if (corpoDizSemSaldo && (status === null || status === 400)) return "sem_saldo";
  // Sem resposta: só o TEMPO ESGOTADO justifica a reserva. Conexão recusada ou
  // DNS não dizem nada sobre o outro provedor — cair por qualquer coisa fora da
  // régua seria inventar degrau.
  if (status === null) return estourouOTempo(entrada.detalhe) ? "tempo_esgotado" : null;
  if (status === 429) return "cota";
  if (status >= 500) return "falha_do_provedor";
  // 400 sem a frase de saldo, 401/402/403/404/422: o pedido ou a credencial. Não cai.
  return null;
}

/**
 * A decisão da reserva configurada, em uma função pura: existe reserva, o
 * motivo está na régua e ainda não se caiu → devolve a tentativa; qualquer
 * outra combinação → `null`, e quem chamou segue com o desfecho de hoje.
 */
export function decidirQuedaDoModeloDeReserva(entrada: {
  reserva: ReservaDeModeloConfigurada | null | undefined;
  status: number | null;
  detalhe?: string | null;
  /** Ver `classificarFalhaDaReservaDoModelo`: a frase de saldo lida na CAUSA. */
  semSaldo?: boolean;
  jaCaiuParaAReserva: boolean;
}): QuedaParaAReservaDoModelo | null {
  const reserva = entrada.reserva;
  // Desligado por padrão: sem configuração, o comportamento é o de hoje.
  if (reserva === null || reserva === undefined) return null;
  if (reserva.provider.trim() === "" || reserva.model.trim() === "") return null;
  // UMA tentativa, sem laço.
  if (entrada.jaCaiuParaAReserva) return null;
  const motivo = classificarFalhaDaReservaDoModelo({
    status: entrada.status,
    detalhe: entrada.detalhe,
    semSaldo: entrada.semSaldo,
  });
  if (motivo === null) return null;
  return {
    acao: "tentar_reserva_do_modelo",
    provedorDeReserva: reserva.provider,
    modeloDeReserva: reserva.model,
    motivo,
  };
}
