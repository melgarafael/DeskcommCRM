/**
 * Lê o corpo de um upload sem nunca guardar mais que `teto` bytes na memória.
 *
 * As rotas de upload conferiam o `content-length` DECLARADO e depois chamavam
 * `req.formData()` / `req.text()`. Só que um envio em partes (chunked) não
 * declara tamanho nenhum: `Number(null ?? 0)` vira 0, passa pela conferência, e
 * o corpo inteiro era materializado antes de o `file.size` ser olhado. Aqui:
 *
 *   - `content-length` presente e acima do teto → 413, sem ler um byte;
 *   - `content-length` presente mas não inteiro (vazio, negativo, decimal) → 400;
 *   - sem `content-length` (envio em partes atrás de proxy, HTTP/2) → aceito: o
 *     teto é garantido pela contagem abaixo, não pelo cabeçalho;
 *   - o stream é lido contando bytes e abortado no primeiro byte além do limite
 *     → 413. O limite é o DECLARADO quando há (já ≤ teto: um corpo maior que o
 *     próprio cabeçalho é malformado, e é o que impede o cabeçalho de mentir
 *     para baixo) e o teto quando não há.
 *
 * Devolve um `Response` com os bytes e o `content-type` original: no runtime
 * Node do Next 16 o `Response` é o do undici, e `.formData()` (multipart
 * inclusive) e `.text()` funcionam nele como funcionariam na Request.
 */
import type { NextResponse } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

/**
 * Aviso de loja, de cobrança ou de pagamento: ids e um pedido em JSON. 1 MiB é
 * folga larga sobre isso.
 */
export const TETO_DO_AVISO = 1_048_576;

/**
 * Aviso de canal de conversa. A API oficial documenta carga de até 3 MB; o canal
 * por QR Code manda a mídia por URL, e no JSON vai só a miniatura. 10 MiB fica
 * acima dos dois.
 */
export const TETO_DO_AVISO_DE_CANAL = 10 * 1_048_576;

interface Opcoes {
  requestId?: string;
  idioma?: Idioma;
  headers?: HeadersInit;
  /** A recusa por tamanho no vocabulário da rota, JÁ traduzida. */
  acimaDoTeto?: string;
  /** Código de erro do 413 quando a rota já tinha contrato próprio. */
  codigo?: string;
}

export type CorpoComTeto = { ok: true; corpo: Response } | { ok: false; response: NextResponse };

export async function lerCorpoComTeto(
  req: Request,
  teto: number,
  opcoes: Opcoes,
): Promise<CorpoComTeto> {
  const { requestId, headers } = opcoes;
  const t = (texto: string) => traduzir(texto, opcoes.idioma ?? IDIOMA_PADRAO);
  const recusa = (response: NextResponse): CorpoComTeto => ({ ok: false, response });
  const grande = () =>
    recusa(
      fail(
        opcoes.codigo ?? "payload_too_large",
        opcoes.acimaDoTeto ?? t("O envio passa do tamanho máximo aceito."),
        413,
        { requestId, headers },
      ),
    );

  const bruto = req.headers.get("content-length");
  let limite = teto;
  if (bruto !== null) {
    if (!/^\d+$/.test(bruto.trim())) {
      return recusa(
        fail("invalid_request", t("O tamanho declarado do envio é inválido."), 400, {
          requestId,
          headers,
        }),
      );
    }
    limite = Number(bruto.trim());
    if (limite > teto) return grande();
  }

  const partes: Uint8Array[] = [];
  let lidos = 0;
  if (req.body) {
    const leitor = req.body.getReader();
    try {
      while (true) {
        const { done, value } = await leitor.read();
        if (done) break;
        lidos += value.byteLength;
        if (lidos > limite) {
          await leitor.cancel().catch(() => undefined);
          return grande();
        }
        partes.push(value);
      }
    } catch {
      return recusa(
        fail("invalid_request", t("Falha ao ler o arquivo enviado."), 400, { requestId, headers }),
      );
    }
  }

  const bytes = new Uint8Array(lidos);
  let posicao = 0;
  for (const parte of partes) {
    bytes.set(parte, posicao);
    posicao += parte.byteLength;
  }
  const tipo = req.headers.get("content-type");
  return {
    ok: true,
    corpo: new Response(bytes, {
      headers: tipo ? { "content-type": tipo } : undefined,
    }),
  };
}
