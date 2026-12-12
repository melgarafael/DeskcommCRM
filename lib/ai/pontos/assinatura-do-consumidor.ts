/**
 * A ASSINATURA DO CONSUMIDOR NÃO É ACESSO DE API — e cada fabricante trata isso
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
 * ─── O que foi medido, e onde ──────────────────────────────────────────────
 *
 * - **OpenAI — autorizada.** É o único fabricante com programa oficial para
 *   produto de terceiro: Sign in with ChatGPT (SIWC), com client_id emitido por
 *   conta. É por isso que o `login_codex` existe e é o único provedor por
 *   assinatura do catálogo (`PROVEDOR_POR_ASSINATURA`).
 *   platform.openai.com/docs — o programa oficial e as condições do plano
 *
 * - **Google — a assinatura do app não rende cota de API.** Gemini AI Pro/Ultra
 *   é assinatura do aplicativo; acesso de API é Google AI Studio (chave) ou
 *   Vertex AI (faturamento de projeto Cloud). Não existe fluxo OAuth de
 *   consumidor publicado para a Developer API. A rota que alguns plugins usam
 *   (Cloud Code Assist, com o client_id do Gemini CLI) é credencial do CLI do
 *   Google, não do nosso produto — não se embarca aqui.
 *   aistudio.google.com/apikey — onde a chave que vale para API é gerada
 *
 * - **Anthropic — proibida a produto de terceiro.** A doc de compliance do
 *   Claude Code só permite rodar o CLI no seu produto se cada usuário final
 *   autenticar com credencial própria e ninguém intermediar consumo; e os
 *   termos passaram a vedar explicitamente token OAuth de plano Free/Pro/Max em
 *   outro produto, ferramenta ou serviço (atualização de 20/02/2026), com
 *   bloqueio técnico desde 09/01/2026. O caminho suportado é chave de API do
 *   Console, Amazon Bedrock ou Google Cloud.
 *   console.anthropic.com — a chave do Console; o plano do app não serve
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

/**
 * Como a assinatura de consumidor daquele fabricante se comporta em relação ao
 * acesso de API que este produto precisa.
 */
export type SituacaoDaAssinatura =
  /** O fabricante autoriza o login do plano em produto de terceiro. */
  | "conecta_pelo_login"
  /** A assinatura é do aplicativo e não inclui cota de API. */
  | "sem_acesso_de_api"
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
    provider: "openai",
    planos: "ChatGPT Plus, Pro ou Business",
    situacao: "conecta_pelo_login",
    texto:
      "A assinatura do ChatGPT conecta pelo login, em IA › Credenciais: é o único plano de consumidor que o fabricante autoriza a usar em outro produto.",
    fonte: "https://platform.openai.com/docs",
  },
  {
    provider: "google",
    planos: "Google AI Pro e Ultra (Gemini)",
    situacao: "sem_acesso_de_api",
    texto:
      "A assinatura do app Gemini não rende cota de API: para usar o Gemini aqui, cole a chave do Google AI Studio.",
    fonte: "https://aistudio.google.com/apikey",
  },
  {
    provider: "anthropic",
    planos: "Claude Pro e Max",
    situacao: "proibida_a_terceiros",
    texto:
      "A Anthropic não permite que outro produto use o login do plano Free, Pro ou Max: para usar o Claude aqui, cole a chave do Console (ou use Bedrock/Vertex).",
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

/**
 * O provedor se conecta pelo LOGIN da assinatura (e não por chave colada)?
 *
 * É a pergunta que o diálogo de credencial faz antes de cobrar uma chave: a
 * mesma que `PROVEDOR_POR_ASSINATURA` responde para o ChatGPT. Aqui ela vem da
 * tabela — se um dia outro fabricante autorizar login de terceiro, a frase da
 * tela e o comportamento andam juntos, em vez de a tela prometer um botão que
 * a rota recusa.
 */
export function assinaturaConectaPeloLogin(provider: string | null | undefined): boolean {
  return assinaturaDoConsumidor(provider)?.situacao === "conecta_pelo_login";
}
