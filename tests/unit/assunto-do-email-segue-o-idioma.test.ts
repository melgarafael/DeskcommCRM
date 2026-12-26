// @vitest-environment node
/**
 * Três defeitos da triagem do francês (#6284):
 *
 *   1. `lib/i18n/traducoes/en.json` tinha 4 chaves corrompidas — uma
 *      substituição em massa trocou "Google" por "Claude Opus 5.5" ou
 *      "Anthropic Agenda" na própria chave. A chave precisa ser exatamente o
 *      texto em português do componente;
 *   2. o assunto dos e-mails de acesso (GoTrue) ficava em português numa
 *      instalação em inglês: `idioma_da_instalacao` e
 *      `assunto_do_email_de_acesso` (`hostgator-setup-kit/_common.sh`) só
 *      conheciam `es`, e `en` caía no português;
 *   3. `install-single-server.sh` gravava `APP_LOCALE pt-BR` fixo, sem perguntar
 *      nem respeitar o ambiente/.env como o `install.sh` faz.
 *
 * O caminho medido do assunto é o real: `gravar_modelos_do_gotrue` rodando
 * sobre um `.env` de instalação em pasta temporária, e o instalador de
 * single-server inteiro com dublê de `docker` e de `install.sh`.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const RAIZ = path.join(__dirname, "..", "..");
const KIT = path.join(RAIZ, "hostgator-setup-kit");
const EN_JSON = path.join(RAIZ, "lib", "i18n", "traducoes", "en.json");
const FR_JSON = path.join(RAIZ, "lib", "i18n", "traducoes", "fr.json");
const BASE_INTERNA_DO_APP = "http://app:3000";

const temporarios: string[] = [];

afterEach(() => {
  while (temporarios.length) rmSync(temporarios.pop()!, { recursive: true, force: true });
});

/** Roda um trecho de bash com o `_common.sh` carregado, como os scripts do kit. */
function bashKit(script: string, args: string[] = []) {
  const r = spawnSync(
    "bash",
    ["-c", `KIT_DIR="$KIT"; . "$KIT_DIR/_common.sh"\n${script}`, "teste", ...args],
    {
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", KIT },
      encoding: "utf8",
    },
  );
  return { saida: r.stdout ?? "", erro: r.stderr ?? "", codigo: r.status };
}

function assunto(modelo: "confirmation" | "recovery", idioma: string, marca?: string): string {
  const r = bashKit('assunto_do_email_de_acesso "$1" "$2" "${3:-}"', [modelo, idioma, marca ?? ""]);
  if (r.codigo !== 0) {
    throw new Error(`assunto_do_email_de_acesso saiu ${r.codigo}: ${r.erro || "(sem stderr)"}`);
  }
  return r.saida;
}

function idiomaDaInstalacao(locale: string): string {
  const raiz = mkdtempSync(path.join(tmpdir(), "idioma-instalacao-"));
  temporarios.push(raiz);
  const env = path.join(raiz, ".env");
  writeFileSync(env, `APP_NAME=Acme\nAPP_LOCALE=${locale}\n`);
  const r = bashKit('idioma_da_instalacao "$1"', [env]);
  if (r.codigo !== 0) {
    throw new Error(`idioma_da_instalacao saiu ${r.codigo}: ${r.erro || "(sem stderr)"}`);
  }
  return r.saida;
}

function valor(arquivo: string, chave: string): string {
  const linha = readFileSync(arquivo, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${chave}=`));
  return linha ? linha.slice(chave.length + 1) : "";
}

describe("en.json: as 4 chaves corrompidas não sobram", () => {
  const catalogo = JSON.parse(readFileSync(EN_JSON, "utf8")) as Record<string, string>;

  it("nenhuma chave troca 'Google' por 'Claude Opus 5.5' ou 'Anthropic Agenda'", () => {
    const corrompidas = Object.keys(catalogo).filter(
      (chave) => /Claude Opus 5\.5/.test(chave) || /Anthropic Agenda/.test(chave),
    );
    expect(corrompidas).toEqual([]);
  });

  it("as quatro chaves verdadeiras (texto em português do componente) estão no catálogo", () => {
    expect(catalogo["Publicação Google"]).toBe("Google publication");
    expect(
      catalogo["Consultar não reserva. Reservar não envia mensagem nem comprova publicação Google."],
    ).toBeTruthy();
    expect(
      catalogo[
        "Chega o primeiro nome do cliente, o serviço, o dia e a hora, quem atende e de onde veio: IA, equipe ou Google Agenda."
      ],
    ).toBeTruthy();
    expect(
      catalogo[
        "Se a agenda estiver ligada ao Google Agenda, quem foi convidado pode receber um e-mail de atualização do Google."
      ],
    ).toBe("If the calendar is connected to Google Calendar, invitees may receive an update email from Google.");
  });
});

describe("assunto do e-mail de acesso: inglês e português", () => {
  it("idioma_da_instalacao reconhece en, fr, as variantes e as opções 3 e 4, além de es e pt-BR", () => {
    expect(idiomaDaInstalacao("en")).toBe("en");
    expect(idiomaDaInstalacao("en-US")).toBe("en");
    expect(idiomaDaInstalacao("3")).toBe("en");
    expect(idiomaDaInstalacao("fr")).toBe("fr");
    expect(idiomaDaInstalacao("fr-CA")).toBe("fr");
    expect(idiomaDaInstalacao("4")).toBe("fr");
    expect(idiomaDaInstalacao("es")).toBe("es");
    expect(idiomaDaInstalacao("es-MX")).toBe("es");
    expect(idiomaDaInstalacao("pt-BR")).toBe("pt-BR");
  });

  it("português: literais que o corpo já usa", () => {
    expect(assunto("confirmation", "pt-BR")).toBe("Confirme seu e-mail");
    expect(assunto("recovery", "pt-BR")).toBe("Redefinir sua senha");
    expect(assunto("confirmation", "pt-BR", "Acme")).toBe("Confirme seu e-mail — Acme");
  });

  it("inglês: o assunto sai em inglês, como o corpo", () => {
    expect(assunto("confirmation", "en")).toBe("Confirm your email");
    expect(assunto("recovery", "en")).toBe("Reset your password");
    expect(assunto("confirmation", "en", "Acme")).toBe("Confirm your email — Acme");
  });

  it("francês: o assunto é a frase do catálogo, como o corpo", () => {
    const catalogo = JSON.parse(readFileSync(FR_JSON, "utf8")) as Record<string, string>;
    expect(assunto("confirmation", "fr")).toBe("Confirmez votre e-mail");
    expect(assunto("recovery", "fr")).toBe("Réinitialiser votre mot de passe");
    expect(assunto("confirmation", "fr")).toBe(catalogo["Confirme seu e-mail"]);
    expect(assunto("recovery", "fr")).toBe(catalogo["Redefinir sua senha"]);
  });

  it("assunto e corpo compartilham a mesma frase do dicionário em pt-BR e en", () => {
    const catalogo = JSON.parse(readFileSync(EN_JSON, "utf8")) as Record<string, string>;
    expect(assunto("confirmation", "en")).toBe(catalogo["Confirme seu e-mail"]);
    expect(assunto("recovery", "en")).toBe(catalogo["Redefinir sua senha"]);
    expect(catalogo["Confirme seu e-mail"]).toBe("Confirm your email");
    expect(catalogo["Redefinir sua senha"]).toBe("Reset your password");
  });

  it("gravar_modelos_do_gotrue numa instalação APP_LOCALE=en grava os assuntos em inglês", () => {
    const raiz = mkdtempSync(path.join(tmpdir(), "email-idioma-en-"));
    temporarios.push(raiz);
    const app = path.join(raiz, "app.env");
    const sbDir = path.join(raiz, "supabase");
    mkdirSync(sbDir);
    const sb = path.join(sbDir, ".env");
    writeFileSync(app, "APP_NAME=Acme\nAPP_LOCALE=en\n");
    writeFileSync(sb, "SITE_URL=https://crm.exemplo.test\n");

    const r = bashKit('gravar_modelos_do_gotrue "$1" "$2" "$3"', [sb, BASE_INTERNA_DO_APP, app]);
    expect(r.codigo, r.erro).toBe(0);
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirm your email");
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe("Reset your password");
  });
});

/** Uma árvore descartável do single-server com dublês de docker e install.sh. */
function arvoreDoSingleServer(): string {
  const raiz = mkdtempSync(path.join(tmpdir(), "single-idioma-"));
  temporarios.push(raiz);
  const kit = path.join(raiz, "hostgator-setup-kit");
  mkdirSync(kit);
  mkdirSync(path.join(raiz, ".runtime", "supabase"), { recursive: true });
  for (const arquivo of readdirSync(KIT)) {
    if (arquivo.endsWith(".sh") || arquivo.endsWith(".yml")) {
      copyFileSync(path.join(KIT, arquivo), path.join(kit, arquivo));
    }
  }
  writeFileSync(
    path.join(kit, "install.sh"),
    "#!/usr/bin/env bash\nprintf 'chamado\\n' >> \"${INSTALL_SH_LOG:-/dev/null}\"\nexit 0\n",
  );
  chmodSync(path.join(kit, "install.sh"), 0o755);
  writeFileSync(
    path.join(raiz, ".runtime", "supabase", ".env"),
    [
      "ANON_KEY=anon_de_teste",
      "SERVICE_ROLE_KEY=service_de_teste",
      "POSTGRES_PASSWORD=senha_de_teste",
      "API_GW_HTTP_PORT=8000",
      "DISABLE_SIGNUP=false",
      "",
    ].join("\n"),
  );
  const bin = path.join(raiz, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "docker"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "\${DOCKER_LOG:-/dev/null}"\nexit 0\n`,
  );
  chmodSync(path.join(bin, "docker"), 0o755);
  // Give the locale fixture a fixed host. macOS lacks /proc/meminfo and
  // ARM hosts would probe published images in this temporary directory.
  writeFileSync(
    path.join(bin, "uname"),
    `#!/bin/sh
if [ "$*" = "-m" ]; then echo x86_64; exit 0; fi
PATH="$TEST_HOST_PATH" exec uname "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(bin, "meminfo"), "MemTotal: 8388608 kB\n");
  writeFileSync(
    path.join(bin, "awk"),
    `#!/bin/sh
if [ "$#" -eq 2 ] && [ "$2" = /proc/meminfo ]; then
  set -- "$1" "$(dirname "$0")/meminfo"
fi
PATH="$TEST_HOST_PATH" exec awk "$@"
`,
    { mode: 0o755 },
  );
  return raiz;
}

function rodarInstalador(
  raiz: string,
  opcoes: { env?: Record<string, string>; entrada?: string } = {},
) {
  const r = spawnSync(
    "bash",
    [path.join(raiz, "hostgator-setup-kit", "install-single-server.sh"), "--domain", "crm.exemplo.com.br"],
    {
      cwd: raiz,
      env: {
        NODE_ENV: "test",
        HOME: process.env.HOME ?? "",
        PATH: `${path.join(raiz, "bin")}:${process.env.PATH ?? ""}`,
        TEST_HOST_PATH: process.env.PATH ?? "",
        DOCKER_LOG: path.join(raiz, "docker.log"),
        INSTALL_SH_LOG: path.join(raiz, "install-sh.log"),
        ...opcoes.env,
      },
      input: opcoes.entrada ?? "",
      encoding: "utf8",
    },
  );
  return { saida: `${r.stdout ?? ""}${r.stderr ?? ""}`, codigo: r.status };
}

describe("install-single-server.sh: o idioma da instalação não é fixo", () => {
  it("APP_LOCALE=en no ambiente grava en no .env e o assunto em inglês no GoTrue", () => {
    const raiz = arvoreDoSingleServer();
    const r = rodarInstalador(raiz, { env: { APP_LOCALE: "en" } });
    expect(r.codigo, r.saida.slice(-800)).toBe(0);
    expect(valor(path.join(raiz, ".env"), "APP_LOCALE")).toBe("en");
    expect(valor(path.join(raiz, ".runtime", "supabase", ".env"), "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe(
      "Confirm your email",
    );
  });

  it("sem APP_LOCALE no ambiente, pergunta o idioma e aceita a opção 3 (English)", () => {
    const raiz = arvoreDoSingleServer();
    const r = rodarInstalador(raiz, { entrada: "3\n" });
    expect(r.codigo, r.saida.slice(-800)).toBe(0);
    expect(r.saida).toContain("English");
    expect(valor(path.join(raiz, ".env"), "APP_LOCALE")).toBe("en");
    expect(valor(path.join(raiz, ".runtime", "supabase", ".env"), "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe(
      "Reset your password",
    );
  });

  it("a opção 4 (Français) grava fr no .env e o assunto em francês no GoTrue", () => {
    const raiz = arvoreDoSingleServer();
    const r = rodarInstalador(raiz, { entrada: "4\n" });
    expect(r.codigo, r.saida.slice(-800)).toBe(0);
    expect(r.saida).toContain("4) Français");
    expect(valor(path.join(raiz, ".env"), "APP_LOCALE")).toBe("fr");
    expect(valor(path.join(raiz, ".runtime", "supabase", ".env"), "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe(
      "Réinitialiser votre mot de passe",
    );
  });

  it("a opção 5 (Українська) grava uk no .env e o assunto em ucraniano no GoTrue", () => {
    const raiz = arvoreDoSingleServer();
    const r = rodarInstalador(raiz, { entrada: "5\n" });
    expect(r.codigo, r.saida.slice(-800)).toBe(0);
    expect(r.saida).toContain("5) Українська");
    expect(valor(path.join(raiz, ".env"), "APP_LOCALE")).toBe("uk");
    expect(valor(path.join(raiz, ".runtime", "supabase", ".env"), "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe(
      "Скинути пароль",
    );
  });

  it("re-execução preserva o APP_LOCALE já gravado no .env, sem perguntar de novo", () => {
    const raiz = arvoreDoSingleServer();
    writeFileSync(path.join(raiz, ".env"), "APP_LOCALE=es\n");
    const r = rodarInstalador(raiz);
    expect(r.codigo, r.saida.slice(-800)).toBe(0);
    expect(valor(path.join(raiz, ".env"), "APP_LOCALE")).toBe("es");
    expect(valor(path.join(raiz, ".runtime", "supabase", ".env"), "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe(
      "Confirma tu correo",
    );
  });
});
