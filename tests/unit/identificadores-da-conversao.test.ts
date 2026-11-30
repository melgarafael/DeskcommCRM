/**
 * Os identificadores da conversão (#5391), fatia 3: o que cada etapa PEDE.
 *
 * O que este arquivo vigia:
 *  - um nome que a plataforma conhece sendo recusado (a tela não teria como
 *    escolher e-mail, nome, IP ou `fbc`);
 *  - um nome que ela NÃO conhece sendo aceito calado — o evento sairia sem o
 *    dado e ninguém veria o erro;
 *  - o padrão deixando de ser o payload de hoje (Meta só `ph`; Google nada) —
 *    ligar a issue não pode mudar quem não mexeu em nada;
 *  - o vocabulário e o banco divergindo (coluna ausente no espelho, CHECK que
 *    aceita valor fora da lista, migration repetindo número/timestamp);
 *  - rótulo novo sem espanhol no dicionário.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import {
  ERRO_IDENTIFICADOR_DESCONHECIDO,
  IDENTIFICADORES_DA_META,
  IDENTIFICADORES_DO_GOOGLE,
  identificadoresDaColuna,
  identificadoresDaPlataforma,
  identificadoresPadrao,
  normalizarIdentificadores,
  valoresDosIdentificadores,
} from "@/lib/conversoes/identificadores-da-conversao";

const RAIZ = join(__dirname, "..", "..");

/** O que a issue #5391 pede que a Meta receba, um a um. */
const PEDIDOS_PELA_ISSUE_NA_META = [
  "ph",
  "em",
  "fn",
  "ln",
  "db",
  "ct",
  "st",
  "zp",
  "country",
  "external_id",
  "client_ip_address",
  "client_user_agent",
  "fbc",
  "fbp",
] as const;

const PEDIDOS_PELA_ISSUE_NO_GOOGLE = [
  "ph",
  "em",
  "fn",
  "ln",
  "ct",
  "st",
  "zp",
  "country",
  "external_id",
  "client_ip_address",
  "client_user_agent",
] as const;

describe("vocabulário dos identificadores da conversão", () => {
  it("aceita, um a um, cada identificador que a issue pede à Meta", () => {
    for (const valor of PEDIDOS_PELA_ISSUE_NA_META) {
      expect(normalizarIdentificadores("meta", [valor]), valor).toEqual({
        ok: true,
        identificadores: [valor],
      });
    }
    expect(valoresDosIdentificadores("meta")).toEqual([...PEDIDOS_PELA_ISSUE_NA_META]);
  });

  it("aceita, um a um, cada identificador que a issue pede ao Google", () => {
    for (const valor of PEDIDOS_PELA_ISSUE_NO_GOOGLE) {
      expect(normalizarIdentificadores("google", [valor]), valor).toEqual({
        ok: true,
        identificadores: [valor],
      });
    }
    // `db`/`fbc`/`fbp` não existem como identificador de usuário do Google:
    // aceitá-los seria gravar um pedido que o transporte não sabe montar.
    for (const fora of ["db", "fbc", "fbp"]) {
      expect(normalizarIdentificadores("google", [fora]), fora).toMatchObject({
        ok: false,
        motivo: "valor_desconhecido",
        invalidos: [fora],
      });
    }
  });

  it("recusa nome fora do vocabulário com os valores recusados à vista", () => {
    expect(normalizarIdentificadores("meta", ["em", "email", "telefone"])).toEqual({
      ok: false,
      motivo: "valor_desconhecido",
      invalidos: ["email", "telefone"],
    });
    // O nome da API é sensível a caixa: `PH` não é `ph`.
    expect(normalizarIdentificadores("meta", ["PH"])).toMatchObject({
      ok: false,
      invalidos: ["PH"],
    });
  });

  it("recusa o que não é lista, em vez de tratar como lista vazia", () => {
    expect(normalizarIdentificadores("meta", "em")).toEqual({
      ok: false,
      motivo: "nao_e_lista",
      invalidos: [],
    });
    expect(normalizarIdentificadores("meta", { em: true })).toMatchObject({
      ok: false,
      motivo: "nao_e_lista",
    });
  });

  it("mantém o payload de hoje como padrão: Meta só o telefone, Google nada", () => {
    expect(identificadoresPadrao("meta")).toEqual(["ph"]);
    expect(identificadoresPadrao("google")).toEqual([]);
    expect(normalizarIdentificadores("meta", undefined)).toEqual({
      ok: true,
      identificadores: ["ph"],
    });
    expect(normalizarIdentificadores("google", null)).toEqual({
      ok: true,
      identificadores: [],
    });
    // Nenhum dado novo entra no padrão: a regra que existia antes da #5391
    // continua mandando exatamente o que mandava.
    for (const identificador of identificadoresDaPlataforma("meta")) {
      if (identificador.dadoNovo) expect(identificadoresPadrao("meta")).not.toContain(identificador.valor);
    }
  });

  it("trata repetição como o mesmo pedido uma vez, sem recusar", () => {
    expect(normalizarIdentificadores("meta", ["em", "ph", "em"])).toEqual({
      ok: true,
      identificadores: ["em", "ph"],
    });
  });

  it("linha corrompida ou de versão futura cai no padrão em vez de derrubar a leitura", () => {
    expect(identificadoresDaColuna("meta", ["em", "campo_que_nao_existe"])).toEqual(["ph"]);
    expect(identificadoresDaColuna("meta", null)).toEqual(["ph"]);
    expect(identificadoresDaColuna("google", ["em"])).toEqual(["em"]);
  });

  it("todo rótulo do vocabulário tem espanhol no dicionário", () => {
    const rotulos = [...IDENTIFICADORES_DA_META, ...IDENTIFICADORES_DO_GOOGLE].map((i) => i.rotulo);
    for (const rotulo of new Set(rotulos)) {
      expect(DICIONARIO[rotulo]?.es, rotulo).toBeTruthy();
    }
    expect(DICIONARIO[ERRO_IDENTIFICADOR_DESCONHECIDO]?.es).toBeTruthy();
  });
});

describe("o banco espelha o vocabulário", () => {
  const migrations = readdirSync(join(RAIZ, "supabase", "migrations")).filter((f) => /^\d+_/.test(f));
  const daIssue = migrations.filter((f) => f.includes("identificadores_da_conversao"));

  it("a migration da issue existe uma vez, com número e timestamp livres", () => {
    expect(daIssue).toHaveLength(1);
    const arquivo = daIssue[0] ?? "";
    const casamento = arquivo.match(/^(\d{14})_(\d{4})_/);
    const timestamp = casamento?.[1] ?? "";
    const numero = casamento?.[2] ?? "";
    expect(numero).toBe("9596");
    expect(migrations.filter((f) => f.slice(15, 19) === numero)).toHaveLength(1);
    expect(migrations.filter((f) => f.startsWith(timestamp))).toHaveLength(1);
  });

  it("a migration e o espelho criam a coluna nas duas tabelas, com o padrão de hoje", () => {
    const migracao = readFileSync(join(RAIZ, "supabase", "migrations", daIssue[0] ?? ""), "utf8");
    const espelho = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    for (const texto of [migracao, espelho]) {
      expect(texto).toContain("meta_ads_conversion_rules_identificadores_conhecidos");
      expect(texto).toContain("google_ads_conversion_rules_identificadores_conhecidos");
      expect(texto).toContain("identificadores jsonb not null default");
    }
    // O CHECK repete o vocabulário: cada valor aceito pela aplicação tem de
    // estar na lista do banco, senão a gravação válida esbarraria no CHECK.
    for (const valor of valoresDosIdentificadores("meta")) {
      expect(migracao, `meta/${valor}`).toContain(`"${valor}"`);
    }
    for (const valor of valoresDosIdentificadores("google")) {
      expect(migracao, `google/${valor}`).toContain(`"${valor}"`);
    }
  });

  it("o espelho não deixa a coluna nascer sem o CHECK nem com default diferente", () => {
    const espelho = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    expect(espelho).toContain(`identificadores jsonb not null default '["ph"]'::jsonb`);
    expect(espelho).toContain(`identificadores jsonb not null default '[]'::jsonb`);
  });
});
