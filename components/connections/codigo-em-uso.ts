/**
 * O código de pareamento que a pessoa está digitando no WhatsApp agora.
 *
 * No celular, ir ao WhatsApp digitar o código fecha a página quando ela foi aberta de
 * dentro do próprio WhatsApp. Ao voltar, a tela pedia outro código, e o novo anulava o
 * que estava sendo digitado. Fica no `localStorage`, e não
 * no `sessionStorage`, porque reabrir o link é outra aba. Vale o tempo de uma sessão à
 * espera; quem descarta antes disso é a tela que acompanha a sessão, quando ela sai da
 * espera (subiu de novo, conectou ou caiu).
 */
const CHAVE = "codigo-de-conexao";
const VALE_MS = 160_000;

export interface CodigoEmUso {
  sessionId: string;
  code: string;
  telefone: string;
  /** Quando foi pedido, em ms. */
  em: number;
}

export function guardarCodigo(codigo: CodigoEmUso): void {
  try {
    localStorage.setItem(CHAVE, JSON.stringify(codigo));
  } catch {
    // Sem armazenamento (aba privada): só perde a comodidade.
  }
}

/** Sem `sessionId`, responde se há algum: é a pergunta de quem ainda não subiu a sessão. */
export function lerCodigo(sessionId?: string): CodigoEmUso | null {
  try {
    const lido = JSON.parse(localStorage.getItem(CHAVE) ?? "null") as CodigoEmUso | null;
    if (!lido?.code) return null;
    if (Date.now() - lido.em > VALE_MS) {
      // Vencido não serve a ninguém, e o telefone da pessoa não fica guardado à toa.
      esquecerCodigo();
      return null;
    }
    return sessionId && lido.sessionId !== sessionId ? null : lido;
  } catch {
    return null;
  }
}

export function esquecerCodigo(): void {
  try {
    localStorage.removeItem(CHAVE);
  } catch {
    // Idem.
  }
}
