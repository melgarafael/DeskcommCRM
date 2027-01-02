/**
 * A LOJA WOOCOMMERCE LIGADA PELA CHAVE DE LEITURA, no vocabulário da conexão.
 *
 * Nem todo plano de hospedagem libera o MySQL para fora. A API da loja responde
 * às mesmas perguntas (produto, preço, estoque) com uma chave que o próprio lojista
 * cria. Para não abrir outra tabela, a loja cabe nas colunas que já existem:
 *
 *   host + port     o domínio da loja
 *   database_name   a pasta onde o WordPress mora ("/" na raiz do domínio)
 *   username        só o FIM da chave, para a pessoa reconhecer qual é
 *   senha cifrada   a chave e o segredo, juntos ("ck_…:cs_…")
 *
 * `username` é lido por qualquer pessoa da empresa (`external_db_connections_safe`),
 * por isso a chave inteira não mora lá.
 *
 * Arquivo PURO: a tela e o servidor usam as mesmas regras.
 */
export const CHAVE_DO_CONSUMIDOR = /^ck_[A-Za-z0-9]{8,100}$/;
export const SEGREDO_DO_CONSUMIDOR = /^cs_[A-Za-z0-9]{8,100}$/;
/** Sem `.` nem `..` como pasta: o pedido tem de ficar dentro do endereço conferido. */
export const PASTA_DA_LOJA = /^\/(?:(?!\.{1,2}(?:\/|$))[A-Za-z0-9._~-]+(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._~-]+)*)?$/;
const DOMINIO_DA_LOJA = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?$/;

export interface EnderecoDaLoja {
  host: string;
  port: number;
  database_name: string;
}

export function enderecoDaLojaValido(e: EnderecoDaLoja): boolean {
  return DOMINIO_DA_LOJA.test(e.host) && PASTA_DA_LOJA.test(e.database_name);
}

/**
 * O que a pessoa digitou ("loja.ua", "https://loja.ua/shop/") nas colunas da
 * conexão. `null` quando não serve. `http://` não serve: a chave viajaria aberta,
 * e o WooCommerce nem a aceita assim.
 */
export function lerEnderecoDaLoja(bruto: string): EnderecoDaLoja | null {
  const texto = bruto.trim();
  if (!texto) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(texto) ? texto : `https://${texto}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  const e = {
    host: url.hostname,
    port: url.port ? Number(url.port) : 443,
    database_name: url.pathname.replace(/\/+$/, "") || "/",
  };
  return enderecoDaLojaValido(e) ? e : null;
}

export function urlDaLoja(e: EnderecoDaLoja): string {
  const porta = e.port === 443 ? "" : `:${e.port}`;
  return `https://${e.host}${porta}${e.database_name === "/" ? "" : e.database_name}`;
}

/** O que vai para `username` e para a senha cifrada. */
export function colunasDaChave(chave: string, segredo: string): { username: string; password: string } {
  return { username: `…${chave.slice(-7)}`, password: `${chave}:${segredo}` };
}
