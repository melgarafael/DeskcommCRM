/**
 * O ponto único de saída (`fetchNoEnderecoConferido`) contra servidores locais:
 * https com certificado de verdade, resposta comprimida e cabeçalhos no fio.
 *
 * O certificado é gerado aqui, por uma CA de teste (openssl), para o nome
 * `NOME`. O endereço conferido é sempre 127.0.0.1: o que se mede é que a
 * conexão presa a um endereço continua validando o certificado contra o NOME.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";

const NOME = "receptor.exemplo.test";
const LOCAL = [{ address: "127.0.0.1", family: 4 }];

async function ouvir(servidor: Server): Promise<number> {
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  return (servidor.address() as AddressInfo).port;
}

async function fechar(servidor: Server): Promise<void> {
  servidor.closeAllConnections();
  await new Promise<void>((ok) => servidor.close(() => ok()));
}

describe("https: a conexão presa ao endereço valida o certificado pelo nome", () => {
  let pasta = "";
  let ca = "";
  let servidor: Server;
  let porta = 0;
  let sniVistos: unknown[] = [];
  const caPadrao = tls.getCACertificates("default");

  beforeAll(async () => {
    pasta = mkdtempSync(path.join(tmpdir(), "saida-https-"));
    const em = (nome: string) => path.join(pasta, nome);
    const ssl = (...args: string[]) => execFileSync("openssl", args, { stdio: "pipe" });
    const chave = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
    ssl("req", "-x509", ...chave, "-keyout", em("ca.key"), "-out", em("ca.pem"), "-days", "2",
      "-subj", "/CN=CA de teste", "-addext", "basicConstraints=critical,CA:TRUE");
    ssl("req", ...chave, "-keyout", em("srv.key"), "-out", em("srv.csr"), "-subj", `/CN=${NOME}`);
    writeFileSync(em("ext.cnf"), `subjectAltName=DNS:${NOME}\n`);
    ssl("x509", "-req", "-in", em("srv.csr"), "-CA", em("ca.pem"), "-CAkey", em("ca.key"),
      "-CAcreateserial", "-out", em("srv.pem"), "-days", "2", "-extfile", em("ext.cnf"));
    ca = readFileSync(em("ca.pem"), "utf8");

    servidor = createHttpsServer(
      { key: readFileSync(em("srv.key")), cert: readFileSync(em("srv.pem")) },
      (req, res) => {
        sniVistos.push((req.socket as tls.TLSSocket).servername);
        res.end("ok");
      },
    );
    porta = await ouvir(servidor);
  });

  afterEach(() => {
    sniVistos = [];
    tls.setDefaultCACertificates(caPadrao);
  });

  afterAll(async () => {
    await fechar(servidor);
    rmSync(pasta, { recursive: true, force: true });
  });

  const confiarNaCaDeTeste = () => tls.setDefaultCACertificates([...caPadrao, ca]);

  it("nome certo: passa, e o servidor recebe o nome no SNI", async () => {
    confiarNaCaDeTeste();
    const resposta = await fetchNoEnderecoConferido(`https://${NOME}:${porta}/`, {}, LOCAL);
    expect(await resposta.text()).toBe("ok");
    expect(sniVistos).toEqual([NOME]);
  });

  it("nome errado no mesmo endereço: recusado pelo certificado", async () => {
    confiarNaCaDeTeste();
    await expect(
      fetchNoEnderecoConferido(`https://outro.exemplo.test:${porta}/`, {}, LOCAL),
    ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    expect(sniVistos).toEqual([]);
  });

  it("sem a CA de teste: recusado (a validação está ligada)", async () => {
    await expect(fetchNoEnderecoConferido(`https://${NOME}:${porta}/`, {}, LOCAL)).rejects.toMatchObject({
      code: expect.stringMatching(/UNABLE_TO_VERIFY|SELF_SIGNED|UNABLE_TO_GET_ISSUER/),
    });
    expect(sniVistos).toEqual([]);
  });
});

describe("resposta comprimida e cabeçalhos no fio", () => {
  let servidor: Server;
  let base = "";
  let pedidos: IncomingMessage[] = [];
  /** O que o servidor responde: codificação declarada e bytes do corpo. */
  let resposta: { codificacao: string; corpo: Buffer } = { codificacao: "", corpo: Buffer.alloc(0) };

  beforeAll(async () => {
    servidor = createHttpServer((req, res) => {
      pedidos.push(req);
      req.resume();
      res.writeHead(200, {
        "content-type": "application/json",
        ...(resposta.codificacao ? { "content-encoding": resposta.codificacao } : {}),
      });
      res.end(resposta.corpo);
    });
    base = `http://127.0.0.1:${await ouvir(servidor)}`;
  });

  afterEach(() => {
    pedidos = [];
  });

  afterAll(() => fechar(servidor));

  const JSON_DO_SERVIDOR = '{"ok":true,"texto":"ação"}';

  it.each([
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
  ] as const)("servidor que responde em %s: o corpo chega aberto", async (codificacao, comprimir) => {
    resposta = { codificacao, corpo: comprimir(JSON_DO_SERVIDOR) };
    const r = await fetchNoEnderecoConferido(base, {}, []);
    expect(await r.json()).toEqual({ ok: true, texto: "ação" });
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("content-length")).toBeNull();
  });

  it("controle: sem codificação o corpo chega como veio", async () => {
    resposta = { codificacao: "", corpo: Buffer.from(JSON_DO_SERVIDOR) };
    const r = await fetchNoEnderecoConferido(base, {}, []);
    expect(await r.text()).toBe(JSON_DO_SERVIDOR);
  });

  it("codificação desconhecida: erro claro, nunca o corpo cru", async () => {
    resposta = { codificacao: "zstd", corpo: Buffer.from("qualquer") };
    await expect(fetchNoEnderecoConferido(base, {}, [])).rejects.toThrow(
      "codificação de resposta não suportada: zstd",
    );
  });

  it("corpo que diz ser gzip e não é: a leitura falha", async () => {
    resposta = { codificacao: "gzip", corpo: Buffer.from(JSON_DO_SERVIDOR) };
    const r = await fetchNoEnderecoConferido(base, {}, []);
    await expect(r.text()).rejects.toThrow();
  });

  it("o teto de quem lê conta os bytes abertos: 64 MB em poucos KB não passam do teto", async () => {
    const TETO = 256 * 1024;
    const pequeno = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    expect(pequeno.byteLength).toBeLessThan(TETO); // comprimido, caberia
    resposta = { codificacao: "gzip", corpo: pequeno };

    const r = await fetchNoEnderecoConferido(base, {}, []);
    // A leitura com teto que os chamadores fazem: soma e desiste ao estourar.
    const leitor = r.body!.getReader();
    let recebido = 0;
    let recusado = false;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      recebido += value.byteLength;
      if (recebido > TETO) {
        await leitor.cancel();
        recusado = true;
        break;
      }
    }
    expect(recusado).toBe(true);
    // Parou perto do teto: o resto dos 64 MB nunca foi aberto.
    expect(recebido).toBeLessThan(TETO + 1024 * 1024);
  });

  it("cabeçalhos: objeto simples sai com a caixa escrita; os padrões só entram se faltarem", async () => {
    resposta = { codificacao: "", corpo: Buffer.from("{}") };
    await fetchNoEnderecoConferido(
      base,
      { method: "POST", headers: { "Content-Type": "application/json", "X-Evento-De-Teste": "lead.created" }, body: "{}" },
      [],
    );
    const crus = pedidos[0]!.rawHeaders.filter((_, i) => i % 2 === 0);
    expect(crus).toEqual(expect.arrayContaining(["Content-Type", "X-Evento-De-Teste", "accept", "user-agent", "accept-encoding"]));
    expect(pedidos[0]!.headers).toMatchObject({
      "content-type": "application/json",
      "x-evento-de-teste": "lead.created",
      accept: "*/*",
      "user-agent": "node",
      "accept-encoding": "identity",
      "content-length": "2",
    });

    await fetchNoEnderecoConferido(base, { headers: { "User-Agent": "outro", Accept: "text/plain" } }, []);
    expect(pedidos[1]!.headers).toMatchObject({ "user-agent": "outro", accept: "text/plain" });
    expect(pedidos[1]!.rawHeaders.filter((h) => /^(user-agent|accept)$/i.test(h))).toEqual(["User-Agent", "Accept"]);
  });
});

describe("resposta que não vira um Response", () => {
  it.each([
    ["status acima de 599", "HTTP/1.1 999 X\r\nContent-Length: 0\r\n\r\n", "status"],
    ["status abaixo de 100", "HTTP/1.1 099 X\r\nContent-Length: 0\r\n\r\n", "status"],
    ["codificação desconhecida", "HTTP/1.1 200 OK\r\nContent-Encoding: constructor\r\nContent-Length: 1\r\n\r\nx", "codificação de resposta não suportada"],
    ["conexão encerrada sem resposta", "HTTP/1.1 101 X\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n", "sem resposta"],
  ])("%s é erro para quem chamou, e a conexão fecha", async (_nome, bruta, mensagem) => {
    let fechou = () => {};
    const fechada = new Promise<void>((ok) => (fechou = ok));
    const servidor = createTcpServer((socket) => {
      socket.on("error", () => undefined);
      socket.on("close", () => fechou());
      socket.once("data", () => socket.write(bruta));
    });
    await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
    const { port } = servidor.address() as AddressInfo;
    await expect(fetchNoEnderecoConferido(`http://${NOME}:${port}/`, {}, LOCAL)).rejects.toThrow(mensagem);
    await fechada;
    await new Promise<void>((ok) => servidor.close(() => ok()));
  });
});
