/** O que a tela e o servidor dividem sobre os modelos incluídos no plano. Sem dependência: vai para o navegador. */

/** A troca para um modelo que o plano não paga (`lib/ai/modelos-do-plano/regra.ts`). */
export const MODELO_FORA_DO_PLANO = "model_requires_own_key";
export const FRASE_DO_MODELO_FORA_DO_PLANO =
  "Este modelo não está incluído no seu plano. Para usá-lo, cadastre a sua própria chave em IA › Credenciais, ou escolha um dos modelos incluídos.";

/** `provedor/modelo`: o mesmo nome de modelo existe em provedores com preços diferentes. */
export function idDoModelo(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/** Um modelo do catálogo, como as listas de modelos incluídos o mostram. Preços em centavos por milhão de tokens. */
export interface ModeloOferecido {
  id: string;
  nome: string;
  entrada: number | null;
  saida: number | null;
}
