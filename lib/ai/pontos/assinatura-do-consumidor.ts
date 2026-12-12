/**
 * A ASSINATURA DO CONSUMIDOR NÃO É CHAVE DE API — e cada fabricante trata isso
 * de um jeito diferente, medido um por um.
 *
 * ─── Por que este arquivo existe ───────────────────────────────────────────
 *
 * O produto já sabia conectar a conta do ChatGPT pela assinatura (#1639), e a
 * tela de Provedores oferece "Google (Gemini)" e "Anthropic (Claude)" logo ao
 * lado. Quem chega ali com o app do Gemini ou do Claude assinado no celular
 * conclui a coisa mais natural do mundo: "já pago, então conecto pela conta".
 * Não conecta — e a conclusão cara vem DEPOIS, quando a assinatura já foi
 * comprada esperando que o CRM a usasse. O prejuízo é do operador e a culpa é
 * da tela, que oferecia os três lado a lado sem dizer que só um aceita login.
 *
 * ─── O que a fonte do fabricante sustenta (lido em 12/12/2026) ─────────────
 *
 * - **OpenAI — conecta pelo login.** Dos três, é o único com programa oficial
 *   para produto de terceiro: Sign in with ChatGPT (SIWC). A página do programa
 *   fala em "eligible users" e não lista planos, por isso a tela também não
 *   lista. É o `login_codex` (`PROVEDOR_POR_ASSINATURA`), e ele vem DESLIGADO
 *   de fábrica: a frase da tela é condicional ao recurso estar ligado.
 *   Fonte da política: developers.openai.com/siwc
 *
 * - **Google — a assinatura não se conecta por login.** Não existe fluxo de
 *   login de consumidor publicado para a API do Gemini; aqui se usa chave do
 *   Google AI Studio. A tela NÃO diz que a assinatura "não rende cota de API":
 *   o Google AI Pro inclui crédito mensal usável no AI Studio, e essa frase foi
 *   desmentida pela fonte. A rota que alguns plugins usam (o client_id do
 *   Gemini CLI) é credencial do CLI do Google, não do nosso produto.
 *   Fonte da política: developers.google.com/program/plans-and-pricing
 *
 * - **Anthropic — vedada a produto de terceiro.** A doc de compliance diz que a
 *   Anthropic não permite a terceiros oferecer o login do Claude.ai nem rotear
 *   requisições pela credencial de plano (a lista de planos lá já mudou uma vez,
 *   por isso a tela não a repete). Aqui se usa chave de API do Console.
 *   Fonte da política: code.claude.com/docs/en/legal-and-compliance
 *
 * As frases da tela dizem só o que não muda a cada anúncio de plano: a imagem
 * que o self-hoster instala demora a ser atualizada. Releia as três fontes
 * antes de mexer em qualquer `texto`.
 *
 * ─── O que este módulo NÃO é ───────────────────────────────────────────────
 *
 * Não é catálogo de provedor (isso é `./provedores`), não decide preço e não
 * chama rede: é vocabulário puro, importado por componente de CLIENTE
 * (`AddCredentialDialog`) e por tela de servidor (Credenciais). Por isso nada
 * aqui pode puxar `@supabase`, `process.env` ou o leitor de token.
 *
 * ─── Os endereços, e por que são ESTES ────────────────────────────────────
 *
 * Cada `fonte` é um host que a catraca de `tests/unit/branding.test.ts` já
 * declara — nenhuma entrada nova no conjunto fechado, nenhum domínio estreando
 * na imagem que o cliente instala. E são os endereços em que a pessoa AGE:
 * confere o direito do plano e gera a chave no mesmo lugar.
 *
 * As frases daqui são chaves de tradução: `traduzir()` no servidor e `useT()`
 * no cliente leem exatamente estes literais, e são eles que o gate de espanhol
 * cobra (`tests/unit/i18n-espanhol-cobre-a-tela`). Texto novo aqui entra também
 * no `lib/i18n/dicionario.ts`, senão o gate reprova — e é assim de propósito.
 */

import { PROVEDOR_POR_ASSINATURA } from "./provedores";

/**
 * Como a assinatura de consumidor daquele fabricante se comporta em relação ao
 * acesso de API que este produto precisa.
 */
export type SituacaoDaAssinatura =
  /** O fabricante autoriza o login do plano em produto de terceiro. */
  | "conecta_pelo_login"
  /** A assinatura não se conecta por login: o acesso é por chave de API. */
  | "pede_chave_de_api"
  /** O fabricante veda usar a credencial do plano em produto de terceiro. */
  | "proibida_a_terceiros";

export interface AssinaturaDoConsumidor {
  /** O id do provedor em `PROVEDORES` — é o que a tela já sabe escolher. */
  provider: string;
  /** O rótulo do que a pessoa assina no site do fabricante. */
  planos: string;
  situacao: SituacaoDaAssinatura;
  /** A frase que a tela mostra. É chave de tradução, não log. */
  texto: string;
  /**
   * Onde a afirmação foi lida — endereço do fabricante, nunca "a internet disse".
   *
   * Só host que a catraca de `tests/unit/branding.test.ts` já declara: o quadro
   * aponta para o lugar em que a pessoa confere o próprio direito e gera a
   * chave, e código que embarca não estreia domínio de terceiro (o motivo está
   * no cabeçalho da tabela).
   */
  fonte: string;
}

/**
 * A TABELA, e a ordem é a da conversa: o que funciona primeiro, depois as duas
 * recusas na ordem em que o operador costuma encontrá-las (Google, que é o
 * provedor mais barato para classificar, e Anthropic, que é o padrão do chat).
 */
export const ASSINATURA_DO_CONSUMIDOR = [
  {
    provider: PROVEDOR_POR_ASSINATURA,
    planos: "Planos do ChatGPT",
    situacao: "conecta_pelo_login",
    texto:
      "A conta do ChatGPT pode ser conectada pelo login, nesta tela, quando o recurso estiver ligado na instalação. Quais planos valem, e com que limites, quem define é a OpenAI.",
    fonte: "https://platform.openai.com/docs",
  },
  {
    provider: "google",
    planos: "Google AI Pro e Ultra (Gemini)",
    situacao: "pede_chave_de_api",
    texto:
      "A assinatura do app Gemini não se conecta por login: para usar o Gemini aqui, cole uma chave de API do Google AI Studio.",
    fonte: "https://aistudio.google.com/apikey",
  },
  {
    provider: "anthropic",
    planos: "Planos do Claude",
    situacao: "proibida_a_terceiros",
    texto:
      "A Anthropic não permite que outro produto use o login de um plano do Claude: para usar o Claude aqui, cole uma chave de API do Console.",
    fonte: "https://console.anthropic.com/settings/keys",
  },
] as const satisfies readonly AssinaturaDoConsumidor[];

/**
 * A linha daquele provedor, ou `null` quando o fabricante não tem plano de
 * consumidor a explicar (OpenRouter, DeepSeek, gateway próprio…).
 *
 * `null` é resposta de primeira classe e é o que mantém a tela quieta nos casos
 * em que não há nada a avisar — um aviso genérico em todo provedor ensina a
 * ignorar o aviso. Entrada desconhecida e id vazio caem no mesmo lugar de
 * propósito: quem não está na tabela não tem o que ler.
 */
export function assinaturaDoConsumidor(
  provider: string | null | undefined,
): AssinaturaDoConsumidor | null {
  if (!provider) return null;
  return (
    (ASSINATURA_DO_CONSUMIDOR as readonly AssinaturaDoConsumidor[]).find(
      (linha) => linha.provider === provider,
    ) ?? null
  );
}
