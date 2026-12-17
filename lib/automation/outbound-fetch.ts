/**
 * A chamada de saída que conecta exatamente no endereço que a guarda conferiu.
 *
 * A guarda (`assertDestinoResolvidoSeguro`) resolve o nome e julga cada
 * endereço. Este `fetch` recebe ESSES endereços e os entrega ao socket
 * (`lookupFixo`): a conexão não consulta o nome de novo, então o endereço
 * usado é o que foi julgado. Sem endereço conferido para um nome, a conexão é
 * recusada — só IP literal dispensa a lista, porque não há o que resolver.
 *
 * Não segue redirecionamento: o 3xx volta como resposta, e quem chama decide
 * (e confere o destino novo pela mesma guarda).
 */
import type { LookupAddress } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

import { lookupFixo } from "@/lib/automation/outbound-ip";

/** Status que o `Response` só aceita sem corpo. */
const SEM_CORPO = new Set([204, 205, 304]);

function corpoDoPedido(corpo: RequestInit["body"], headers: Headers): string | Uint8Array | undefined {
  if (corpo === undefined || corpo === null) return undefined;
  if (typeof corpo === "string") return corpo;
  if (corpo instanceof URLSearchParams) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    return corpo.toString();
  }
  if (corpo instanceof Uint8Array) return corpo;
  if (corpo instanceof ArrayBuffer) return new Uint8Array(corpo);
  // ponytail: string, formulário e bytes cobrem webhook, MCP e OAuth. Stream,
  // Blob e FormData entram quando um chamador precisar.
  throw new Error("corpo de saída não suportado");
}

export async function fetchNoEnderecoConferido(
  input: string | URL,
  init: RequestInit,
  enderecos: LookupAddress[],
): Promise<Response> {
  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsafe_url:scheme");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const headers = new Headers(init.headers);
  // Os mesmos padrões do `fetch` global, para quem recebe não notar a troca.
  if (!headers.has("accept")) headers.set("accept", "*/*");
  if (!headers.has("user-agent")) headers.set("user-agent", "node");
  // ponytail: sem descompressão aqui; pede o corpo cru. Servidor que comprimir
  // mesmo assim pede zlib neste ponto.
  if (!headers.has("accept-encoding")) headers.set("accept-encoding", "identity");
  const corpo = corpoDoPedido(init.body, headers);
  const signal = init.signal ?? undefined;
  const transporte = url.protocol === "https:" ? https : http;

  return await new Promise<Response>((resolve, reject) => {
    const req = transporte.request(
      url,
      {
        method: init.method ?? "GET",
        headers: Object.fromEntries(headers.entries()),
        // ponytail: uma conexão por pedido. Agente com keep-alive por destino
        // conferido entra se a latência das chamadas em série pesar.
        agent: false,
        ...(signal ? { signal } : {}),
        lookup: lookupFixo(hostname, enderecos),
        ...(url.protocol === "https:" && isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (incoming) => {
        const doServidor = new Headers();
        for (const [nome, valor] of Object.entries(incoming.headers)) {
          for (const v of Array.isArray(valor) ? valor : valor === undefined ? [] : [valor]) {
            doServidor.append(nome, v);
          }
        }
        const status = incoming.statusCode ?? 502;
        const sem = SEM_CORPO.has(status) || init.method === "HEAD";
        if (sem) incoming.resume();
        resolve(
          new Response(sem ? null : (Readable.toWeb(incoming) as ReadableStream), {
            status,
            statusText: incoming.statusMessage,
            headers: doServidor,
          }),
        );
      },
    );
    // Prazo estourado sai como no `fetch`: o motivo do sinal, não o erro do socket.
    req.once("error", (erro) => reject(signal?.aborted ? signal.reason : erro));
    req.end(corpo);
  });
}
