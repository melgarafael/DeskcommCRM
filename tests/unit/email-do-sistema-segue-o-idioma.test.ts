// @vitest-environment node
/**
 * O ASSUNTO DO E-MAIL DE ACESSO SEGUE O IDIOMA DA INSTALAÇÃO (#4302).
 *
 * ─── O que estava errado ───────────────────────────────────────────────────
 *
 * O corpo do e-mail de acesso já sai no idioma da instalação: o app serve
 * `/email-templates/{confirmation,recovery}` com o texto do dicionário. O
 * ASSUNTO, não: o GoTrue o lê de `GOTRUE_MAILER_SUBJECTS_*`, e os dois lados do
 * kit que gravam essa chave escreviam português FIXO — `_common.sh`
 * (`gravar_modelos_do_gotrue`) e `marca-emails.sh`. O resultado é o defeito
 * que a #4302 descreve, meio e-mail traduzido: instalação em espanhol, corpo
 * « Confirma tu correo », caixa de entrada « Confirme seu e-mail ».
 *
 * ─── Por que a frase é LITERAL, e não um molde com variável ────────────────
 *
 * `assunto_do_email_de_acesso` escolhe a frase por idioma num `case`. Não é
 * `t("chave")` com queda para o português: chave ausente cairia em PT em
 * silêncio, que é exatamente como o espanhol vira português. O teste cobra a
 * igualdade com o dicionário da interface (`traduzir`) para que a cópia do kit
 * não drife da fonte de texto da tela — mesma frase no corpo e na caixa.
 *
 * ─── O caminho medido ─────────────────────────────────────────────────────
 *
 * Não é a função isolada: é `gravar_modelos_do_gotrue` rodando de verdade,
 * sobre um `.env` de instalação em pasta temporária, como no
 * `tests/shell/gotrue-modelos-recuperacao.test.sh`. A diferença é que aqui o
 * `.env` do app existe e diz `APP_LOCALE=es`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";

const KIT = path.join(process.cwd(), "hostgator-setup-kit");
const BASE_INTERNA_DO_APP = "http://app:3000";

const temporarios: string[] = [];

afterEach(() => {
  while (temporarios.length) rmSync(temporarios.pop()!, { recursive: true, force: true });
});

/**
 * Roda um trecho de bash com o `_common.sh` carregado, como os scripts do kit
 * o carregam. Sem `set -e` de propósito: o teste do kit já mediu que o arquivo
 * é sourced sem ele, e o `-e` transformaria qualquer `grep` vazio em morte.
 */
function bash(script: string, args: string[] = []) {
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

/** O assunto que o kit grava, pela função que os dois caminhos usam. */
function assunto(modelo: "confirmation" | "recovery", idioma: string, marca?: string): string {
  const r = bash('assunto_do_email_de_acesso "$1" "$2" "${3:-}"', [modelo, idioma, marca ?? ""]);
  if (r.codigo !== 0) {
    throw new Error(`assunto_do_email_de_acesso saiu ${r.codigo}: ${r.erro || "(sem stderr)"}`);
  }
  return r.saida;
}

/** O valor cru de uma chave no `.env`, como `valor_do_env` o lê. */
function valor(arquivo: string, chave: string): string {
  const linha = readFileSync(arquivo, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${chave}=`));
  return linha ? linha.slice(chave.length + 1) : "";
}

/** Uma instalação de mentira: o `.env` do app (idioma) e o do Supabase (assunto). */
function instalacao(locale: string | null, assuntoAtual?: string) {
  const raiz = mkdtempSync(path.join(tmpdir(), "email-idioma-"));
  temporarios.push(raiz);
  const app = path.join(raiz, ".env");
  const pastaSb = path.join(raiz, "supabase");
  mkdirSync(pastaSb);
  const sb = path.join(pastaSb, ".env");
  writeFileSync(app, `APP_NAME=Acme\n${locale === null ? "" : `APP_LOCALE=${locale}\n`}`);
  writeFileSync(sb, `SITE_URL=https://crm.exemplo.test\n${assuntoAtual ?? ""}`);
  return { app, sb };
}

function gravar(appEnv: string, sbEnv: string) {
  const r = bash('gravar_modelos_do_gotrue "$1" "$2" "$3"', [sbEnv, BASE_INTERNA_DO_APP, appEnv]);
  if (r.codigo !== 0) {
    throw new Error(`gravar_modelos_do_gotrue saiu ${r.codigo}: ${r.erro || "(sem stderr)"}`);
  }
}

// ─── A frase, por idioma, igual à do dicionário da interface ───────────────

describe("a frase do assunto é a do dicionário, no idioma pedido", () => {
  it("confirmação: português e espanhol, literais", () => {
    expect(assunto("confirmation", "pt-BR")).toBe("Confirme seu e-mail");
    expect(assunto("confirmation", "es")).toBe("Confirma tu correo");
  });

  it("recuperação: português e espanhol, literais", () => {
    expect(assunto("recovery", "pt-BR")).toBe("Redefinir sua senha");
    expect(assunto("recovery", "es")).toBe("Restablecer tu contraseña");
  });

  it("francês: literais, também (#6273)", () => {
    expect(assunto("confirmation", "fr")).toBe("Confirmez votre e-mail");
    expect(assunto("recovery", "fr")).toBe("Réinitialiser votre mot de passe");
  });

  it("ucraniano: literais, também", () => {
    expect(assunto("confirmation", "uk")).toBe("Підтвердьте e-mail");
    expect(assunto("recovery", "uk")).toBe("Скинути пароль");
  });

  it("não drifa do dicionário da interface: a mesma frase do corpo, em cada idioma", () => {
    for (const modelo of ["confirmation", "recovery"] as const) {
      const titulo = modelo === "confirmation" ? "Confirme seu e-mail" : "Redefinir sua senha";
      for (const idioma of ["pt-BR", "es", "fr", "uk"] as const) {
        expect(assunto(modelo, idioma), `${modelo} em ${idioma}`).toBe(traduzir(titulo, idioma));
      }
    }
  });

  it("a marca entra DEPOIS da frase, com travessão — nunca dentro dela", () => {
    expect(assunto("confirmation", "pt-BR", "Acme")).toBe("Confirme seu e-mail — Acme");
    expect(assunto("confirmation", "es", "Acme")).toBe("Confirma tu correo — Acme");
  });
});

// ─── O caminho real: o `.env` do Supabase depois de o kit rodar ────────────

describe("gravar_modelos_do_gotrue: o assunto nasce no idioma da instalação", () => {
  it("instalação em espanhol: assunto em espanhol, e não em português", () => {
    const { app, sb } = instalacao("es");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirma tu correo");
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe("Restablecer tu contraseña");
  });

  it("instalação em francês: assunto em francês (#6273)", () => {
    const { app, sb } = instalacao("fr");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirmez votre e-mail");
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe("Réinitialiser votre mot de passe");
  });

  it("instalação em português: nada muda — é o texto que já saía", () => {
    const { app, sb } = instalacao("pt-BR");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirme seu e-mail");
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe("Redefinir sua senha");
  });

  it("sem APP_LOCALE no .env do app: cai em português, como antes", () => {
    const { app, sb } = instalacao(null);
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirme seu e-mail");
  });

  it("etiqueta regional (es-MX) casa pelo primário", () => {
    const { app, sb } = instalacao("es-MX");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirma tu correo");
  });

  it("o assunto que o operador escreveu não é sobrescrito, nem em espanhol", () => {
    const { app, sb } = instalacao("es", "GOTRUE_MAILER_SUBJECTS_RECOVERY=Sua senha nova na Loja\n");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_RECOVERY")).toBe("Sua senha nova na Loja");
    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirma tu correo");
  });

  it("quem já instalou em espanhol com a semente em português é corrigido", () => {
    const { app, sb } = instalacao("es", "GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirme seu e-mail\n");
    gravar(app, sb);

    expect(valor(sb, "GOTRUE_MAILER_SUBJECTS_CONFIRMATION")).toBe("Confirma tu correo");
  });
});

// ─── O OUTRO caminho: a nuvem, onde o assunto viaja no PATCH ───────────────
//
// No Supabase da nuvem não existe `.env` do GoTrue a editar: o assunto é um
// campo da Management API, e quem o envia é `marca-emails.sh`. O dublê de
// `curl` guarda o corpo do PATCH e o devolve na releitura — o caminho inteiro
// roda, e o que se lê é o JSON que sairia para a API de verdade.

function dubleDeCurl(raiz: string): string {
  const bin = path.join(raiz, "bin");
  mkdirSync(bin);
  const curl = path.join(bin, "curl");
  writeFileSync(
    curl,
    `#!/usr/bin/env bash
corpo="$CAPTURA/corpo.json"
dado=""
while [ $# -gt 0 ]; do
  case "$1" in
    -d) dado="\${2:-}"; shift 2 ;;
    *) shift ;;
  esac
done
if [ -n "$dado" ]; then
  printf '%s' "$dado" > "$corpo"
  cat "$corpo"
elif [ -f "$corpo" ]; then
  cat "$corpo"
else
  printf '%s' '{"site_url":"https://crm.exemplo.test","uri_allow_list":""}'
fi
`,
  );
  chmodSync(curl, 0o755);
  return bin;
}

function assuntosEnviados(locale: string): Record<string, string> {
  const raiz = mkdtempSync(path.join(tmpdir(), "marca-emails-"));
  temporarios.push(raiz);
  const bin = dubleDeCurl(raiz);
  const env = path.join(raiz, ".env");
  writeFileSync(
    env,
    [
      "APP_NAME=Acme",
      `APP_LOCALE=${locale}`,
      "NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklmnop.supabase.co",
      "NEXT_PUBLIC_APP_URL=https://crm.exemplo.test",
      "",
    ].join("\n"),
  );

  const r = spawnSync("bash", [path.join(KIT, "marca-emails.sh"), "--env", env], {
    cwd: process.cwd(),
    env: {
      NODE_ENV: "test",
      HOME: process.env.HOME ?? "",
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      CAPTURA: raiz,
      SUPABASE_ACCESS_TOKEN: "sbp_de_teste",
    },
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`marca-emails.sh saiu ${r.status}: ${r.stderr || r.stdout}`);
  }
  return JSON.parse(readFileSync(path.join(raiz, "corpo.json"), "utf8")) as Record<string, string>;
}

describe("marca-emails.sh: o assunto enviado à nuvem segue o idioma da instalação", () => {
  it("instalação em espanhol envia assunto em espanhol", () => {
    const enviado = assuntosEnviados("es");

    expect(enviado.mailer_subjects_confirmation).toBe("Confirma tu correo — Acme");
    expect(enviado.mailer_subjects_recovery).toBe("Restablecer tu contraseña — Acme");
  });

  it("instalação em português envia o de sempre", () => {
    const enviado = assuntosEnviados("pt-BR");

    expect(enviado.mailer_subjects_confirmation).toBe("Confirme seu e-mail — Acme");
    expect(enviado.mailer_subjects_recovery).toBe("Redefinir sua senha — Acme");
  });
});
