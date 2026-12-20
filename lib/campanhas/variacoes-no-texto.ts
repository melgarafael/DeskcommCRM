/**
 * Variação do texto da campanha: `{olá|oi|e aí}` (A26).
 *
 * Um texto idêntico para a lista inteira é o padrão que o anti-spam do canal costuma pegar. A variação dentro da frase deixa o operador escrever UMA campanha e mandar
 * redações diferentes. (A cadeia de envio da CAMPANHA não passa pelo gate de repetição do agente,
 * mas o WhatsApp pega o texto idêntico em lista fria do mesmo jeito.)
 *
 * ─── Regras, todas de propósito ────────────────────────────────────────────
 *
 * - **Chave simples, no mínimo duas opções.** `{a|b}` varia; `{{nome}}` é variável e nunca é lida
 *   aqui (a variação não casa quando a chave está colada a outra chave); `{{primeiro_nome|"x"}}`
 *   (texto de reserva) também fica fora, porque as chaves são duplas. Chave com uma opção só,
 *   opção vazia ou quebra de linha dentro NÃO varia: fica literal, como veio.
 * - **Uma linha só por opção.** A divisão em mensagens (balões) conta o corpo congelado ANTES do
 *   sorteio; opção com quebra de linha mudaria o número de balões depois de contado.
 * - **O dado do contato nunca abre, fecha nem divide uma variação.** O corpo é renderizado em duas
 *   passadas (a preparação troca as variáveis e congela; o envio sorteia). Na primeira, o valor
 *   entra blindado (`{`, `|` e `}` ganham uma marca invisível) e só é devolvido ao normal depois
 *   do sorteio. Assim `{a|b}` escrito no NOME de alguém não casa, e "Ana|Bia" não vira uma
 *   terceira opção de `{Oi {{primeiro_nome}}|Olá}`.
 * - **Variável dentro da opção funciona**: a preparação a troca primeiro, e o sorteio escolhe
 *   entre as opções já preenchidas.
 * - **Estável por destinatário.** Com `semente` (o id do destinatário), a opção de cada grupo sai de
 *   um hash da semente e da posição do grupo: re-tentar o mesmo envio mantém a mesma frase, e
 *   destinatários diferentes se espalham pelas opções. Sem semente (envio de teste), sorteio comum.
 * - Só texto livre. Modelo aprovado pela Meta é fixo e não passa por aqui.
 */

// Uma opção é texto sem `{`, `}`, `|` nem quebra de linha, MAS aceita os três blindados (o símbolo
// seguido de U+2060, que é como o dado do contato chega aqui). A chave que abre não pode estar
// blindada (`(?!\u2060)`), e a barra que separa também não (`\|(?!\u2060)`).
const OPCAO = String.raw`(?:[^{}\n|]|[{}|](?=\u2060))+`;
const VARIACAO = new RegExp(String.raw`(?<!\{)\{(?!\u2060)(${OPCAO}(?:\|(?!\u2060)${OPCAO})+)\}(?!\})`, "g");
const SEPARADOR = /\|(?!\u2060)/;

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

export function aplicarVariacoes(texto: string, semente?: string): string {
  let posicao = -1;
  return texto.replace(VARIACAO, (inteiro, miolo: string) => {
    const opcoes = miolo.split(SEPARADOR).map((o) => o.trim());
    if (opcoes.length < 2 || opcoes.some((o) => o.length === 0)) return inteiro;
    posicao += 1;
    const indice =
      semente === undefined
        ? Math.floor(Math.random() * opcoes.length)
        : hash32(`${semente}:${posicao}`) % opcoes.length;
    return opcoes[indice] ?? inteiro;
  });
}
