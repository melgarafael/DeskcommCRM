// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const kit = resolve("hostgator-setup-kit");
const install = readFileSync(resolve(kit, "install.sh"), "utf8");
const comecar = readFileSync(resolve(kit, "comecar.sh"), "utf8");
const comum = readFileSync(resolve(kit, "_common.sh"), "utf8");
const singleServer = readFileSync(resolve(kit, "install-single-server.sh"), "utf8");
const senhaDeTeste = "senha-ficticia-4993";

function trecho(fonte: string, inicio: string, fim: string) {
  const de = fonte.indexOf(inicio);
  const ate = fonte.indexOf(fim, de);
  expect(de, inicio).toBeGreaterThanOrEqual(0);
  expect(ate, fim).toBeGreaterThan(de);
  return fonte.slice(de, ate + fim.length);
}

function bash(script: string, variaveis: Record<string, string> = {}) {
  const resultado = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", KIT_DIR: kit, ...variaveis },
  });
  expect(resultado.status, resultado.error?.message ?? resultado.stderr).toBe(0);
  return resultado.stdout;
}

function banner(sameServer: boolean) {
  // Executa o banner real, isolado das operações de instalação e de rede.
  return bash(
    `set -euo pipefail
    source "$KIT_DIR/_i18n.sh"
    PROJECT_DIR="$(mktemp -d)"; trap 'rm -rf "$PROJECT_DIR"' EXIT
    c_grn() { printf '%s' "$1"; }
    pendencia_dos_emails() { :; }
    pendencia_do_email() { :; }
    pendencia_da_ia() { :; }
    dc_files() { printf '%s' '-f docker-compose.prod.yml'; }
    ${trecho(comum, "MARCA_ESTRELA_NOME=", "\n}\n")}
    ${trecho(install, "telemetria_no_banner() {", "\nDONE\n")}`,
    {
      DOMAIN: "crm.exemplo.com",
      COMUNIDADE_GRATUITA_URL: "https://gratuita.exemplo.com",
      COMUNIDADE_PAGA_URL: "https://paga.exemplo.com",
      OWNER_EMAIL: "admin@crm.exemplo.com",
      OWNER_PASSWORD: senhaDeTeste,
      SENTRY_DSN: "off",
      ...(sameServer ? { SINGLE_SERVER: "1" } : {}),
    },
  );
}

describe("senha na conclusão da instalação", () => {
  it("indica o arquivo e a chave da senha inicial no single-server", () => {
    const saida = banner(true);
    expect(saida).toContain("Instalação concluída!");
    const linhaDaSenha = saida.split("\n").find((linha) => linha.trim().startsWith("senha:"));
    expect(linhaDaSenha).toContain("OWNER_PASSWORD");
    expect(linhaDaSenha).toContain(".env");
    expect(linhaDaSenha).toContain("pasta do CRM");
    expect(saida).not.toContain(senhaDeTeste);
  });

  it("mantém a mensagem original para quem escolheu a senha no instalador comum", () => {
    const saida = banner(false);
    expect(saida).toContain("senha:  (a que você definiu)\n");
    expect(saida).not.toContain(senhaDeTeste);
  });

  it("mostra só o local da senha no resumo final do próprio single-server", () => {
    const saida = bash(
      trecho(singleServer, "cat <<EOF\n\nCredenciais iniciais", "\nEOF\n"),
      {
        CREDENTIALS_FILE: "/crm/.runtime/admin-credentials",
        owner_email: "admin@crm.exemplo.com",
        owner_password: senhaDeTeste,
        aviso_email: "",
      },
    );
    expect(saida).toContain("/crm/.runtime/admin-credentials");
    expect(saida).not.toContain(senhaDeTeste);
  });
});

describe("estrela na conclusão da instalação", () => {
  it("pede a estrela uma vez, com o link de docs/obrigado.md", () => {
    const saida = banner(false);
    expect(saida).toContain("☆ Star");
    expect(saida.match(/docs\/obrigado\.md/g)).toHaveLength(1);
  });
});

describe("comunidade no fim da instalação", () => {
  it("o fim feliz mostra a gratuita primeiro e a paga depois, dita como paga", () => {
    const saida = banner(false);
    const gratuita = saida.indexOf("https://gratuita.exemplo.com");
    const paga = saida.indexOf("https://paga.exemplo.com");
    expect(gratuita).toBeGreaterThanOrEqual(0);
    expect(paga).toBeGreaterThan(gratuita);
    expect(saida).toContain("Comunidade paga do criador do projeto: https://paga.exemplo.com");
  });

  it("quem travou recebe a gratuita, nunca a página de vendas da paga", () => {
    const travados = [
      trecho(install, "cat <<SEM_CADEADO", "\nSEM_CADEADO\n"),
      trecho(install, "cat <<INCOMPLETO", "\nINCOMPLETO\n"),
      trecho(comecar, "cat <<FIM\n  ─── Quando travar", "\nFIM\n"),
    ];
    for (const bloco of travados) {
      expect(bloco).toContain("${COMUNIDADE_GRATUITA_URL}");
      expect(bloco).not.toContain("COMUNIDADE_PAGA_URL");
    }
  });
});
