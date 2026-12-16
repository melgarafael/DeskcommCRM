/**
 * DEPOIS DE DESCONECTAR E RECONECTAR, A AGENDA PRINCIPAL VOLTA A SER DESTINO.
 *
 * ─── O defeito medido na main @ 922e93a96f ─────────────────────────────────
 *
 * `desconectar/route.ts:129-139` apagava os calendários da conexão e marcava a
 * linha como `disconnected`, sem zerar `calendar_selection_revision`. O
 * `callback/route.ts:362-384` faz upsert pela mesma chave e reaproveita a linha,
 * com a revisão antiga. E `fn_google_catalog` (baseline.sql:53195) só marcava
 * `is_destination` quando `fresh` era verdadeiro:
 *
 *   fresh := (select count(*) from calendar_connections ...)=1
 *            and conn.calendar_selection_revision=0
 *            and not exists (... k.is_destination);
 *
 * Reconectando a mesma conta, a revisão já não era zero; conectando outra conta
 * com a antiga ainda na tabela como `disconnected`, a contagem já não era um.
 * Nos dois casos nenhuma agenda ficava como destino e o claim gravava
 * "Escolha uma agenda de destino nas configurações.".
 *
 * ─── O que esta cerca cobra ─────────────────────────────────────────────────
 *
 * A última definição de `fn_google_catalog` no baseline e a da migration 9736
 * não podem voltar a condicionar o destino padrão a revisão zero nem à
 * contagem de conexões. O destino nasce pela ausência de agenda de destino
 * VIVA do usuário (is_destination, available, access_role gravável e conexão
 * que não foi desconectada), e os destinos mortos são limpos antes de marcar a primária para não
 * deixar dois destinos para o claim. A migration e o apêndice precisam ter o
 * mesmo corpo de função.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const BASELINE = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
const DIR_MIGRATIONS = join(RAIZ, "supabase", "migrations");

const ASSINATURA = "create or replace function public.fn_google_catalog(";

function arquivoDaMigration9736(): string {
  const arquivos = readdirSync(DIR_MIGRATIONS).filter(
    (f) => f.endsWith(".sql") && /^20261216095509_9736_destino_apos_reconectar\.sql$/.test(f),
  );
  expect(
    arquivos.length,
    "a migration 9736 do #6248 não está em supabase/migrations/",
  ).toBe(1);
  return join(DIR_MIGRATIONS, arquivos[0]!);
}

/** Corpo da ÚLTIMA definição de `fn_google_catalog` no texto (o baseline aplica tudo em ordem). */
function ultimaDefinicao(sql: string, origem: string): string {
  const inicio = sql.lastIndexOf(ASSINATURA);
  expect(inicio, `fn_google_catalog não encontrada em ${origem}`).toBeGreaterThanOrEqual(0);
  const resto = sql.slice(inicio);
  const abertura = /\$([a-z_]*)\$/i.exec(resto);
  expect(abertura, `delimitador da função não encontrado em ${origem}`).not.toBeNull();
  const marca = abertura![0];
  const fim = resto.indexOf(marca, abertura!.index + marca.length);
  expect(fim, `corpo da função não terminou em ${origem}`).toBeGreaterThan(0);
  return resto.slice(0, fim + marca.length);
}

/** Sem comentário de linha e sem forma de espaço: o que o Postgres executa, para comparar. */
function executavel(sql: string): string {
  return sql
    .split("\n")
    .map((linha) => linha.replace(/--.*$/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A expressão que decide se o catálogo deve criar o destino padrão. */
function expressaoSemDestino(corpo: string): string {
  const m = /sem_destino\s*:=\s*not exists\s*\(([\s\S]*?)\)\s*;/.exec(corpo);
  expect(m, "`sem_destino := not exists (...)` não encontrado na definição vigente").not.toBeNull();
  return m![1]!;
}

const BASELINE_CATALOGO = ultimaDefinicao(BASELINE, "supabase/baseline.sql");
const MIGRATION_9736 = arquivoDaMigration9736();
const MIGRATION_SQL = readFileSync(MIGRATION_9736, "utf8");
const MIGRATION_CATALOGO = ultimaDefinicao(MIGRATION_SQL, MIGRATION_9736);

describe("fn_google_catalog: destino após desconectar e reconectar (#6248)", () => {
  it("controle: a sonda acha a última definição e a migration 9736", () => {
    expect(existsSync(join(RAIZ, "supabase", "baseline.sql"))).toBe(true);
    expect(BASELINE_CATALOGO.length, "corpo de fn_google_catalog curto demais").toBeGreaterThan(800);
    expect(MIGRATION_CATALOGO.length, "corpo de fn_google_catalog na migration curto demais").toBeGreaterThan(800);
    expect(MIGRATION_SQL, "a migration precisa carregar o manifest do #6248").toMatch(
      /^-- manifest: .*#6248/m,
    );
  });

  it("a última definição no baseline não volta a condicionar o destino à revisão zero nem à contagem de conexões", () => {
    const codigo = executavel(BASELINE_CATALOGO);
    expect(
      codigo,
      "o destino padrão voltou a exigir calendar_selection_revision = 0; é essa condição " +
        "que impede a reconexão da mesma conta de recuperar o destino",
    ).not.toMatch(/calendar_selection_revision\s*=\s*0/);
    expect(
      codigo,
      "o destino padrão voltou a exigir exatamente uma linha em calendar_connections; a linha " +
        "disconnected da conta antiga continua contando e bloqueia a conta nova",
    ).not.toMatch(/count\s*\(\s*\*\s*\)\s*from\s+public\.calendar_connections/i);
  });

  it("o destino padrão nasce quando não existe agenda de destino viva do usuário", () => {
    const condicao = expressaoSemDestino(executavel(BASELINE_CATALOGO));
    expect(condicao, "a condição não olha para os calendários do usuário").toMatch(
      /public\.calendar_connection_calendars\s+k/i,
    );
    expect(condicao, "a condição precisa cruzar a conexão da agenda").toMatch(
      /join\s+public\.calendar_connections\s+x/i,
    );
    expect(condicao, "a condição precisa olhar o dono da conexão").toMatch(
      /x\.user_id\s*=\s*conn\.user_id/i,
    );
    expect(
      condicao,
      "conexão em recuo passageiro (rate_limited, token_expired) mantém a escolha; só a desconectada deixa de contar",
    ).toMatch(/x\.status\s*<>\s*'disconnected'/i);
    expect(condicao, "só agenda disponível conta como destino vivo").toMatch(
      /k\.available/i,
    );
    expect(condicao, "só agenda gravável conta como destino vivo").toMatch(
      /k\.access_role\s+in\s*\(\s*'owner'\s*,\s*'writer'\s*\)/i,
    );
    expect(condicao, "a condição precisa reconhecer a marca de destino").toMatch(
      /k\.is_destination/i,
    );
  });

  it("ao criar o destino padrão limpa destinos mortos e marca a primária gravável", () => {
    const codigo = executavel(BASELINE_CATALOGO);
    expect(codigo, "limpar destinos mortos evita dois destinos para o claim").toMatch(
      /update\s+public\.calendar_connection_calendars\s+k\s+set\s+is_destination\s*=\s*false\s+from\s+public\.calendar_connections\s+x/i,
    );
    expect(codigo, "a primária só vira destino se disponível e gravável").toMatch(
      /set\s+is_destination\s*=\s*true\s+where\s+organization_id\s*=\s*p_org\s+and\s+connection_id\s*=\s*p_connection\s+and\s+is_primary\s+and\s+available\s+and\s+access_role\s+in\s*\(\s*'owner'\s*,\s*'writer'\s*\)/i,
    );
  });

  it("a migration 9736 e a última definição do baseline têm o mesmo corpo de função", () => {
    expect(
      executavel(MIGRATION_CATALOGO),
      "a migration e o apêndice do baseline divergiram no corpo de fn_google_catalog",
    ).toBe(executavel(BASELINE_CATALOGO));
  });
});
