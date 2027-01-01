import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O WAHA 2026.11.1 não completa a vinculação por código no NOWEB, e o compose conserta a biblioteca
 * ao ligar (WhiskeySockets/Baileys#3104). Aqui roda o COMANDO de verdade, contra as linhas de
 * verdade da imagem: um `sed` que não casa sai com 0 e não conserta nada.
 */
const compose = readFileSync(path.resolve(__dirname, "../../docker-compose.prod.yml"), "utf8");
const servico = compose.slice(compose.indexOf("\n  waha:\n"), compose.indexOf("\n  redis:\n"));
// Sem parser de YAML: o repositório não tem um. É o bloco literal do `command`, sem o recuo dele.
const roteiro = /\n {4}command:\n {6}- \/bin\/sh\n {6}- -c\n {6}- \|\n((?: {8}.*\n)+)/.exec(servico)?.[1]?.replace(/^ {8}/gm, "");
// O roteiro é o da imagem (sed GNU): `sed -i` sem sufixo e `\n` na substituição. O sed BSD do
// macOS recusa os dois. No CI nunca pula: lá o sed é GNU, e se deixar de ser o caso tem de reprovar.
const SED_GNU = spawnSync("sed", ["--version"]).status === 0;
const DA_IMAGEM = "/app/node_modules/@adiwajshing/baileys/lib/Socket";
const RECV = `            case 'link_code_companion_reg':
                const linkCodeCompanionReg = getBinaryNodeChild(node, 'link_code_companion_reg');
                const ref = toRequiredBuffer(getBinaryNodeChildBuffer(linkCodeCompanionReg, 'link_code_pairing_ref'));
`;
const SOCKET = `        if (!creds.me) {
            node = generateRegistrationNode(creds, config);
        }
                            tag: 'link_code_pairing_nonce',
                            attrs: {},
                            content: '0'
`;

/** Liga o serviço numa pasta de mentira. Devolve os dois arquivos e se o WAHA chegou a subir. */
function ligar(pasta: string) {
  const script = roteiro!.replaceAll("$$", "$").replaceAll(DA_IMAGEM, pasta).replace("exec /entrypoint.sh", "echo subiu");
  const r = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });
  const ler = (nome: string) => readFileSync(path.join(pasta, nome), "utf8");
  return { subiu: r.stdout.trim() === "subiu", erro: r.stderr, ler };
}
function imagem(arquivos: Record<string, string>) {
  const pasta = path.join(mkdtempSync(path.join(tmpdir(), "waha-")), "Socket");
  mkdirSync(pasta);
  for (const [nome, texto] of Object.entries(arquivos)) writeFileSync(path.join(pasta, nome), texto);
  return pasta;
}

describe("vincular o WhatsApp por código (WAHA NOWEB)", () => {
  it("o serviço tem o comando que conserta", () => expect(roteiro).toContain("primary_hello"));

  it("⭐ os três defeitos saem ao ligar, e ligar de novo não mexe em nada", (ctx) => {
    ctx.skip(!SED_GNU && !process.env.CI, "precisa do sed GNU da imagem; o sed BSD do macOS recusa o roteiro");
    const pasta = imagem({ "messages-recv.js": RECV, "socket.js": SOCKET });
    const primeira = ligar(pasta);
    expect(primeira.erro).toBe("");
    expect(primeira.subiu).toBe(true);
    const recv = primeira.ler("messages-recv.js");
    const socket = primeira.ler("socket.js");
    expect(recv.split("\n")[2]!.trim()).toBe("if (linkCodeCompanionReg?.attrs.stage !== 'primary_hello') break;");
    expect(socket).toContain("if (!creds.me || (creds.pairingCode && !creds.account && !creds.signalIdentities?.length)) {");
    expect(socket).toContain("content: Buffer.alloc(1)");
    expect(socket).not.toContain("content: '0'");

    const segunda = ligar(pasta);
    expect(segunda.subiu).toBe(true);
    expect(segunda.ler("messages-recv.js")).toBe(recv);
    expect(segunda.ler("socket.js")).toBe(socket);
  });

  it("a imagem que já traz o conserto passa intacta", () => {
    const pasta = imagem({ "messages-recv.js": "attrs.stage !== 'primary_hello'\n", "socket.js": SOCKET });
    expect(ligar(pasta).ler("socket.js")).toBe(SOCKET);
  });

  it("⭐ sem a biblioteca no lugar de sempre, o WAHA liga do mesmo jeito", () => {
    expect(ligar(path.join(tmpdir(), "nao-existe-esta-pasta")).subiu).toBe(true);
  });
});
