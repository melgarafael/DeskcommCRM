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
 *
 * Resposta comprimida (`content-encoding` gzip, deflate ou br) é aberta em
 * FLUXO: nada é acumulado aqui, então o teto de tamanho de quem lê conta os
 * bytes já abertos e corta a leitura no ponto em que estoura. Codificação
 * desconhecida é erro, nunca corpo cru entregue como se fosse o conteúdo.
 */
import type { LookupAddress } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import { lookupFixo } from "@/lib/automation/outbound-ip";

/** Status que o `Response` só aceita sem corpo. */
const SEM_CORPO = new Set([204, 205, 304]);

const ABRIR: Record<string, (() => NodeJS.ReadWriteStream) | undefined> = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

function corpoDoPedido(corpo: RequestInit["body"]): string | Uint8Array | undefined {
  if (corpo === undefined || corpo === null) return undefined;
  if (typeof corpo === "string" || corpo instanceof Uint8Array) return corpo;
  if (corpo instanceof URLSearchParams) return corpo.toString();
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
  const dados = new Headers(init.headers);
  // Quem passa um objeto simples tem os nomes enviados com a caixa que escreveu.
  const simples = init.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers);
  const headers: Record<string, string> = simples
    ? { ...(init.headers as Record<string, string>) }
    : Object.fromEntries(dados.entries());
  const padrao = (nome: string, valor: string) => {
    if (!dados.has(nome)) headers[nome] = valor;
  };
  // Os mesmos padrões do `fetch` global, para quem recebe não notar a troca.
  padrao("accept", "*/*");
  padrao("user-agent", "node");
  padrao("accept-encoding", "identity");
  if (init.body instanceof URLSearchParams) {
    padrao("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
  }
  const corpo = corpoDoPedido(init.body);
  const signal = init.signal ?? undefined;
  const transporte = url.protocol === "https:" ? https : http;

  return await new Promise<Response>((resolve, reject) => {
    const req = transporte.request(
      url,
      {
        method: init.method ?? "GET",
        headers,
        // ponytail: uma conexão por pedido. Agente com keep-alive por destino
        // conferido entra se a latência das chamadas em série pesar.
        agent: false,
        ...(signal ? { signal } : {}),
        lookup: lookupFixo(hostname, enderecos),
        ...(url.protocol === "https:" && isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (incoming) => {
        // Todo erro ao montar a resposta é entregue a quem chamou.
        try {
          const doServidor = new Headers();
          for (const [nome, valor] of Object.entries(incoming.headers)) {
            for (const v of Array.isArray(valor) ? valor : valor === undefined ? [] : [valor]) {
              doServidor.append(nome, v);
            }
          }
          const status = incoming.statusCode ?? 502;
          const sem = SEM_CORPO.has(status) || init.method === "HEAD";
          if (sem) incoming.resume();
          let fluxo: Readable = incoming;
          const codificacao = (incoming.headers["content-encoding"] ?? "identity").trim().toLowerCase();
          if (!sem && codificacao !== "identity" && codificacao !== "") {
            const abrir = Object.hasOwn(ABRIR, codificacao) ? ABRIR[codificacao] : undefined;
            if (!abrir) {
              incoming.destroy();
              reject(new Error(`codificação de resposta não suportada: ${codificacao.slice(0, 40)}`));
              return;
            }
            // `pipeline` derruba os dois lados juntos: erro de leitura chega a quem
            // lê, e quem desiste no meio (teto) encerra também a conexão.
            fluxo = pipeline(incoming, abrir(), () => undefined) as unknown as Readable;
            doServidor.delete("content-encoding");
            doServidor.delete("content-length");
          }
          resolve(
            new Response(sem ? null : (Readable.toWeb(fluxo) as ReadableStream), {
              status,
              statusText: incoming.statusMessage,
              headers: doServidor,
            }),
          );
        } catch (erro) {
          incoming.destroy();
          reject(erro);
        }
      },
    );
    // Prazo estourado sai como no `fetch`: o motivo do sinal, não o erro do socket.
    req.once("error", (erro) => reject(signal?.aborted ? signal.reason : erro));
    // Toda chamada termina: conexão fechada sem resposta é falha. Depois do desfecho, não tem efeito.
    req.once("close", () => reject(signal?.aborted ? signal.reason : new Error("conexão encerrada sem resposta")));
    req.end(corpo);
  });
}
