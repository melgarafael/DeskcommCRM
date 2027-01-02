/**
 * Leitura da API REST da loja (`/wp-json/wc/v3`). SÓ GET: nada aqui escreve.
 *
 * A chave vai no cabeçalho, nunca na URL (que fica em log), embora o WooCommerce
 * aceite as duas formas. A conexão sai no endereço que `validarHostDeBanco`
 * acabou de conferir: o nome não é resolvido de novo entre a guarda e o socket.
 */
import { isIPv6 } from "node:net";

import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";

import { validarHostDeBanco } from "../../guardas";
import { urlDaLoja } from "../../loja-woocommerce";
import type { ConexaoExterna } from "../../types";

import { FRASE_DA_FALHA, type FalhaDaLoja } from "./falhas";

const PRAZO_MS = 10_000;
const TETO_DE_BYTES = 2_000_000;

export class ErroDaLoja extends Error {
  constructor(readonly falha: FalhaDaLoja) {
    super(FRASE_DA_FALHA[falha]);
    this.name = "ErroDaLoja";
  }
}

async function lerComTeto(res: Response): Promise<string> {
  const leitor = res.body?.getReader();
  if (!leitor) return "";
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) return Buffer.concat(partes).toString("utf8");
    total += value.byteLength;
    if (total > TETO_DE_BYTES) {
      await leitor.cancel();
      throw new ErroDaLoja("resposta_invalida");
    }
    partes.push(value);
  }
}

export interface PaginaDaLoja {
  itens: Record<string, unknown>[];
  /** O total que a loja diz ter (`X-WP-Total`), além da página devolvida. */
  total: number;
}

export type LeitorDaLoja = (rota: string, parametros: Record<string, string>) => Promise<PaginaDaLoja>;

export function criarLeitorDaLoja(c: ConexaoExterna): LeitorDaLoja {
  const base = urlDaLoja({ host: c.host, port: c.port, database_name: c.database });
  return async (rota, parametros) => {
    const alvo = await validarHostDeBanco(c.host);
    if (!alvo.ok) throw new ErroDaLoja("loja_inalcancavel");
    let status: number;
    let total: number;
    let corpo: string;
    try {
      const res = await fetchNoEnderecoConferido(
        `${base}/wp-json/wc/v3/${rota}?${new URLSearchParams(parametros)}`,
        {
          method: "GET",
          headers: {
            authorization: `Basic ${Buffer.from(c.password).toString("base64")}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(PRAZO_MS),
        },
        alvo.enderecos.map((address) => ({ address, family: isIPv6(address) ? 6 : 4 })),
      );
      status = res.status;
      total = Number(res.headers.get("x-wp-total"));
      corpo = await lerComTeto(res);
    } catch (e) {
      throw e instanceof ErroDaLoja ? e : new ErroDaLoja("loja_inalcancavel");
    }
    if (status >= 300 && status < 400) throw new ErroDaLoja("endereco_redireciona");
    if (status === 401 || status === 403) throw new ErroDaLoja("chave_recusada");
    if (status === 404) throw new ErroDaLoja("api_nao_encontrada");
    if (status !== 200) throw new ErroDaLoja("loja_com_erro");
    let dados: unknown;
    try {
      dados = JSON.parse(corpo.replace(/^\uFEFF/, ""));
    } catch {
      throw new ErroDaLoja("resposta_invalida");
    }
    if (!Array.isArray(dados)) throw new ErroDaLoja("resposta_invalida");
    const itens = dados.filter((x): x is Record<string, unknown> => x !== null && typeof x === "object");
    return { itens, total: Number.isFinite(total) ? Math.max(total, itens.length) : itens.length };
  };
}
