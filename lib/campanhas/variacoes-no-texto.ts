/**
 * Variação do texto da campanha: `{olá|oi|e aí}` (A26).
 *
 * Um texto idêntico para a lista inteira é o padrão que o anti-spam do canal costuma pegar, e a
 * trava de repetição da cadeia de envio (`lib/agent-engine/spinning/engine.ts`) veta a partir do
 * 3º envio parecido. A variação dentro da frase deixa o operador escrever UMA campanha e mandar
 * redações diferentes.
 *
 * ─── Regras, todas de propósito ────────────────────────────────────────────
 *
 * - **Chave simples, no mínimo duas opções.** `{a|b}` varia; `{{nome}}` é variável e nunca é lida
 *   aqui (a variação não casa quando a chave está colada a outra chave); `{{primeiro_nome|"x"}}`
 *   (texto de reserva) também fica fora, porque as chaves são duplas. Chave com uma opção só,
 *   opção vazia ou quebra de linha dentro NÃO varia: fica literal, como veio.
 * - **Uma linha só por opção.** A divisão em mensagens (balões) conta o corpo congelado ANTES do
 *   sorteio; opção com quebra de linha mudaria o número de balões depois de contado.
 * - **O sorteio vem ANTES da troca de variáveis** (quem chama passa o texto ainda com as
 *   variáveis): o dado do contato nunca é lido como variação. O valor entra blindado para a
 *   segunda passada (`{` vira marca interna), então `{a|b}` escrito no NOME de alguém não casa.
 * - **Estável por destinatário.** Com `semente` (o id do destinatário), a opção de cada grupo sai de
 *   um hash da semente e da posição do grupo: re-tentar o mesmo envio mantém a mesma frase, e
 *   destinatários diferentes se espalham pelas opções. Sem semente (envio de teste), sorteio comum.
 * - Só texto livre. Modelo aprovado pela Meta é fixo e não passa por aqui.
 */

// `(?!\u2060)`: o valor de contato entra blindado como `{` + U+2060 (`CHAVE_BLINDADA`); essa chave
// NÃO abre uma variação, senão `{João|Zé}` escrito no nome de alguém seria sorteado.
const VARIACAO = /(?<!\{)\{(?!\u2060)([^{}\n|]+(?:\|[^{}\n|]+)+)\}(?!\})/g;

/** FNV-1a de 32 bits: sem dependência de Node, serve também no navegador. */
function hash32(texto: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // Mistura final (murmur3): sem ela os bits baixos de `semente:0` e `semente:1` andam juntos e
  // dois grupos no mesmo texto só combinariam metade das opções.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Quantos grupos `{a|b}` o texto tem (para a tela avisar). */
export function contarVariacoes(texto: string): number {
  let n = 0;
  for (const m of texto.matchAll(VARIACAO)) {
    const opcoes = (m[1] ?? "").split("|").map((o) => o.trim());
    if (opcoes.length >= 2 && opcoes.every((o) => o.length > 0)) n += 1;
  }
  return n;
}

export function aplicarVariacoes(texto: string, semente?: string): string {
  let posicao = -1;
  return texto.replace(VARIACAO, (inteiro, miolo: string) => {
    const opcoes = miolo.split("|").map((o) => o.trim());
    if (opcoes.length < 2 || opcoes.some((o) => o.length === 0)) return inteiro;
    posicao += 1;
    const indice =
      semente === undefined
        ? Math.floor(Math.random() * opcoes.length)
        : hash32(`${semente}:${posicao}`) % opcoes.length;
    return opcoes[indice] ?? inteiro;
  });
}
