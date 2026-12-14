/**
 * Cache em memória da aparência da bolha, por chave pública.
 *
 * `GET /api/v1/webchat/bolha/<chave>` é pedida pelo `webchat.js` a cada página do site do
 * cliente. Sem cache, cada página viraria três consultas ao banco (conexão, organização,
 * módulo) só para devolver uma frase e uma cor que quase nunca mudam. O navegador guarda a
 * resposta por um minuto, mas cada visitante novo é um pedido novo: num site movimentado, é
 * este cache que segura o banco.
 *
 * Guarda também o "não existe" (`null`), e guarda um `null` só: chave inexistente, conexão
 * arquivada, organização suspensa, módulo desligado e chat pausado continuam indistinguíveis,
 * dentro e fora do cache. Erro de consulta NÃO é guardado.
 *
 * É do processo: com mais de uma instância do app, cada uma tem o seu, e a validade curta é o
 * que as mantém próximas. Quem muda a conexão (`esquecerBolha`) limpa a entrada na própria
 * instância; nas outras, a mudança aparece quando a validade vence.
 *
 * Tamanho limitado: a chave vem da URL, e sem teto qualquer um encheria a memória pedindo
 * chaves inventadas. Cheio, sai a entrada mais antiga.
 */
import type { AparenciaDaBolha } from "./bolha";

/** Um minuto: o mesmo tempo que o navegador guarda a resposta. */
export const VALIDADE_DO_CACHE_DA_BOLHA_MS = 60_000;
export const TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA = 500;

interface Entrada {
  expiraEm: number;
  /** `null` = a rota responde 404 para esta chave. */
  aparencia: AparenciaDaBolha | null;
}

export type LeituraDoCacheDaBolha = { achou: true; aparencia: AparenciaDaBolha | null } | { achou: false };

const entradas = new Map<string, Entrada>();

/** O que está guardado para a chave e ainda vale em `agoraMs`. Entrada vencida sai na leitura. */
export function lerDoCacheDaBolha(chave: string, agoraMs: number): LeituraDoCacheDaBolha {
  const entrada = entradas.get(chave);
  if (entrada === undefined) return { achou: false };
  if (entrada.expiraEm <= agoraMs) {
    entradas.delete(chave);
    return { achou: false };
  }
  return { achou: true, aparencia: entrada.aparencia };
}

/** Guarda a aparência (ou o "não existe") da chave por um minuto a partir de `agoraMs`. */
export function guardarNoCacheDaBolha(chave: string, aparencia: AparenciaDaBolha | null, agoraMs: number): void {
  // Regravar tira e põe de novo: o `Map` mantém a ordem de entrada, e a mais antiga é a primeira.
  entradas.delete(chave);
  while (entradas.size >= TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA) {
    const maisAntiga = entradas.keys().next().value;
    if (maisAntiga === undefined) break;
    entradas.delete(maisAntiga);
  }
  entradas.set(chave, { expiraEm: agoraMs + VALIDADE_DO_CACHE_DA_BOLHA_MS, aparencia });
}

/** Tira a chave do cache: quem mudou o tema, a configuração ou a chave vê a bolha nova já. */
export function esquecerBolha(chave: string | null | undefined): void {
  if (typeof chave === "string") entradas.delete(chave);
}

/** Zera o cache. Só os testes chamam. */
export function esvaziarCacheDaBolha(): void {
  entradas.clear();
}

/** Quantas entradas há. Só os testes leem. */
export function tamanhoDoCacheDaBolha(): number {
  return entradas.size;
}
