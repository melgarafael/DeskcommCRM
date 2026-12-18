/**
 * Os identificadores da conversão (#5391), fatia 3: o que cada etapa PEDE.
 *
 * O que este arquivo vigia:
 *  - um nome que a plataforma conhece sendo recusado (a tela não teria como
 *    escolher e-mail, nome, IP ou `fbc`);
 *  - um nome que ela NÃO conhece sendo aceito calado — o evento sairia sem o
 *    dado e ninguém veria o erro;
 *  - o padrão deixando de ser o payload de hoje (Meta: `ph` + os cookies da
 *    página; Google: o `ph` que o opt-in já liga) — ligar a issue não pode
 *    mudar quem não mexeu em nada, e um default mais pobre que o payload é a
 *    regressão silenciosa que o CR do #5484 mediu;
 *  - o vocabulário e o banco divergindo (coluna ausente no espelho, CHECK que
 *    aceita valor fora da lista, migration repetindo número/timestamp);
 *  - rótulo novo sem espanhol no dicionário.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import {
  ERRO_EXIGIDO_NAO_ENVIADO,
  ERRO_IDENTIFICADOR_DESCONHECIDO,
  IDENTIFICADORES_DA_META,
  IDENTIFICADORES_DO_GOOGLE,
  MOTIVO_EXIGIDOS_AUSENTES,
  identificadoresDaColuna,
  identificadoresDaPlataforma,
  identificadoresExigidosDaColuna,
  identificadoresPadrao,
  identificadoresQueFaltam,
  normalizarIdentificadores,
  normalizarIdentificadoresExigidos,
  valoresDosIdentificadores,
} from "@/lib/conversoes/identificadores-da-conversao";
import { MOTIVO_LEGIVEL } from "@/lib/conversoes/estado-da-conexao";
import { montarUserData } from "@/lib/plataformas-de-anuncio/meta/conversions";
import { telefoneDoEvento } from "@/lib/plataformas-de-anuncio/google/telefone";
import type {
  ConversaoOffline,
  CredencialDeConversao,
} from "@/lib/plataformas-de-anuncio/types";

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

  it("mantém o payload de hoje como padrão: Meta telefone + cookies da página, Google telefone", () => {
    // O CR do #5484 mediu a regressão: com o default antigo (`["ph"]`/`[]`) a
    // regra pré-existente passava a pedir MENOS do que o evento leva hoje —
    // `fbc`/`fbp` sumiam do pedido na Meta e o `ph` sumia no Google. O padrão
    // é o payload de HOJE, campo a campo.
    expect(identificadoresPadrao("meta")).toEqual(["ph", "fbc", "fbp"]);
    expect(identificadoresPadrao("google")).toEqual(["ph"]);
    expect(normalizarIdentificadores("meta", undefined)).toEqual({
      ok: true,
      identificadores: ["ph", "fbc", "fbp"],
    });
    expect(normalizarIdentificadores("google", null)).toEqual({
      ok: true,
      identificadores: ["ph"],
    });
    // Nenhum dado que HOJE não sai entra no padrão: a regra que existia antes
    // da #5391 continua pedindo exatamente o que o transporte manda.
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
    expect(identificadoresDaColuna("meta", ["em", "campo_que_nao_existe"])).toEqual([
      "ph",
      "fbc",
      "fbp",
    ]);
    expect(identificadoresDaColuna("meta", null)).toEqual(["ph", "fbc", "fbp"]);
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
    expect(numero).toBe("9648");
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
    expect(espelho).toContain(`identificadores jsonb not null default '["ph","fbc","fbp"]'::jsonb`);
    expect(espelho).toContain(`identificadores jsonb not null default '["ph"]'::jsonb`);
    expect(espelho).toContain(`identificadores_exigidos jsonb not null default '[]'::jsonb`);
  });

  // O update.sh re-aplica o baseline numa instalação que JÁ tem as tabelas: o
  // `create table if not exists` é pulado, e coluna escrita só dentro dele
  // nunca nasce ali. Os leitores (COLUNAS) e o envio passariam a cair em 42703.
  it("o espelho cria as colunas por `add column if not exists`, que alcança quem já instalou", () => {
    const espelho = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    for (const tabela of ["meta_ads_conversion_rules", "google_ads_conversion_rules"]) {
      for (const coluna of ["identificadores", "identificadores_exigidos"]) {
        const alter = new RegExp(
          `alter table public\\.${tabela}\\s+add column if not exists ${coluna} jsonb not null default`,
        );
        expect(espelho, `${tabela}.${coluna}`).toMatch(alter);
      }
    }
  });
});

/**
 * O MÍNIMO POR ETAPA (#5391) — a segunda escolha que o autor da issue apontou
 * como faltando no PR #5484.
 *
 * O que este bloco vigia, um por um:
 *  - `[]` não barra nada: é o comportamento de hoje, e nenhuma regra antiga
 *    pode passar a exigir `ph` só por a coluna existir;
 *  - exigir o que a etapa NÃO envia é a regra impossível — recusada aqui com o
 *    nome à vista e, no banco, pelo CHECK de subconjunto (`<@`);
 *  - o evento que não atinge o mínimo sai do livro-razão como `skipped` com
 *    motivo PRÓPRIO, nunca como enviado;
 *  - o mínimo atravessa os dois consumidores de etapa (Meta e Google).
 */
describe("o mínimo por etapa (#5391)", () => {
  it("sem escolha não há mínimo: `[]`, e não o padrão da plataforma", () => {
    // `null`/ausente NÃO herda `["ph"]`: a regra que existia antes desta coluna
    // tem de continuar enviando exatamente o que enviava.
    expect(normalizarIdentificadoresExigidos("meta", undefined, ["ph"])).toEqual({
      ok: true,
      exigidos: [],
    });
    expect(normalizarIdentificadoresExigidos("meta", null, ["ph"])).toEqual({
      ok: true,
      exigidos: [],
    });
    expect(normalizarIdentificadoresExigidos("google", [], [])).toEqual({
      ok: true,
      exigidos: [],
    });
    expect(identificadoresExigidosDaColuna("meta", null, ["ph"])).toEqual([]);
  });

  it("aceita o subconjunto do que a etapa envia, sem repetir", () => {
    expect(normalizarIdentificadoresExigidos("meta", ["ph", "em", "ph"], ["ph", "em"])).toEqual({
      ok: true,
      exigidos: ["ph", "em"],
    });
    expect(normalizarIdentificadoresExigidos("google", ["em"], ["ph", "em"])).toEqual({
      ok: true,
      exigidos: ["em"],
    });
  });

  it("recusa nome fora do vocabulário com o valor à vista", () => {
    expect(normalizarIdentificadoresExigidos("meta", ["email"], ["ph"])).toEqual({
      ok: false,
      motivo: "valor_desconhecido",
      invalidos: ["email"],
    });
    // `fbc` não é identificador de usuário do Google (#5391).
    expect(normalizarIdentificadoresExigidos("google", ["fbc"], ["ph"])).toMatchObject({
      ok: false,
      motivo: "valor_desconhecido",
      invalidos: ["fbc"],
    });
    expect(normalizarIdentificadoresExigidos("meta", "em", ["ph"])).toMatchObject({
      ok: false,
      motivo: "nao_e_lista",
    });
  });

  it("recusa exigir o que a etapa não envia, com motivo próprio", () => {
    // A regra impossível: o evento nunca levaria `em` e nunca casaria — e o
    // motivo tem de dizer isso, não "nome desconhecido".
    expect(normalizarIdentificadoresExigidos("meta", ["ph", "em"], ["ph"])).toEqual({
      ok: false,
      motivo: "exigido_nao_enviado",
      invalidos: ["em"],
    });
    expect(ERRO_EXIGIDO_NAO_ENVIADO).toMatch(/não está entre os que esta etapa envia/);
    // Linha corrompida (versão futura, UPDATE manual) não derruba a leitura:
    // cai em "sem mínimo", que é o comportamento de hoje.
    expect(identificadoresExigidosDaColuna("meta", ["em"], ["ph"])).toEqual([]);
  });

  it("diz o que falta no evento, e nada quando o mínimo é vazio", () => {
    expect(identificadoresQueFaltam([], [])).toEqual([]);
    expect(identificadoresQueFaltam(["ph"], ["ph", "em"])).toEqual([]);
    expect(identificadoresQueFaltam(["ph", "em"], ["ph"])).toEqual(["em"]);
  });

  it("o evento pulado tem motivo próprio e texto para quem opera", () => {
    expect(MOTIVO_EXIGIDOS_AUSENTES).toBe("identificadores_exigidos_ausentes");
    expect(MOTIVO_LEGIVEL[MOTIVO_EXIGIDOS_AUSENTES]).toMatch(/não foi enviado/);
    expect(DICIONARIO[ERRO_EXIGIDO_NAO_ENVIADO]?.es).toBeTruthy();

    // O envio registra `skipped` com o motivo ANTES de qualquer transporte: um
    // evento que não atinge o mínimo não pode terminar como `sent`.
    const envio = readFileSync(join(RAIZ, "lib", "conversoes", "envio.handler.ts"), "utf8");
    expect(envio).toContain('registra("skipped", MOTIVO_EXIGIDOS_AUSENTES');
    expect(envio.indexOf("MOTIVO_EXIGIDOS_AUSENTES")).toBeLessThan(
      envio.indexOf("transporteDe(plataforma)"),
    );
  });

  it("os dois consumidores de etapa levam o mínimo da regra para o envio", () => {
    const meta = readFileSync(join(RAIZ, "lib", "conversoes", "etapa-meta.handler.ts"), "utf8");
    const google = readFileSync(
      join(RAIZ, "lib", "conversoes", "qualificacao.handler.ts"),
      "utf8",
    );
    expect(meta).toContain("regra.identificadoresExigidos");
    expect(google).toContain("regra?.identificadoresExigidos");
  });
});

describe("o banco guarda o mínimo como subconjunto do enviado", () => {
  const migrations = readdirSync(join(RAIZ, "supabase", "migrations")).filter((f) => /^\d+_/.test(f));
  const daIssue = migrations.filter((f) => f.includes("identificadores_da_conversao"));

  it("a coluna nasce com `[]` e o CHECK de subconjunto nas duas tabelas", () => {
    const migracao = readFileSync(join(RAIZ, "supabase", "migrations", daIssue[0] ?? ""), "utf8");
    const espelho = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    for (const texto of [migracao, espelho]) {
      expect(texto.match(/identificadores_exigidos jsonb not null default '\[\]'::jsonb/g)).toHaveLength(2);
      expect(texto).toContain("meta_ads_conversion_rules_identificadores_exigidos_subconjunto");
      expect(texto).toContain("google_ads_conversion_rules_identificadores_exigidos_subconjunto");
      // O operador é o de contenção jsonb sobre arrays: exigido ⊆ enviado.
      expect(texto.match(/identificadores_exigidos <@ identificadores/g)).toHaveLength(2);
      expect(texto).toContain("meta_ads_conversion_rules_identificadores_exigidos_conhecidos");
      expect(texto).toContain("google_ads_conversion_rules_identificadores_exigidos_conhecidos");
    }
    // O vocabulário do CHECK é o MESMO da aplicação, coluna nova inclusive.
    for (const valor of valoresDosIdentificadores("meta")) {
      expect(migracao, `meta/${valor}`).toContain(`"${valor}"`);
    }
  });
});

/**
 * A PARIDADE DO PADRÃO COM O PAYLOAD DE HOJE (CR do #5484).
 *
 * O efeito medido lendo os dois ramos: a migration dava às colunas os defaults
 * `["ph"]` (Meta) e `[]` (Google), e `identificadoresDaColuna` devolve esse
 * default para TODA regra pré-existente — a que nunca escolheu nada. Nessa
 * leitura a regra antiga passava a DECLARAR menos do que o evento leva hoje:
 * `fbc`/`fbp` sumiam do pedido na Meta (eles vão no lead vindo da página,
 * #2317) e o telefone sumia no Google (ele vai quando a conexão tem o
 * opt-in). O comentario da migration afirmava "Default [] = nada muda", que é
 * falso nessa leitura: é a tela, a regravação preservante e o CHECK de
 * subconjunto que consomem essa leitura.
 *
 * Este bloco compara o OBJETO, campo a campo: o payload que o transporte monta
 * hoje versus o que a regra lida com coluna ausente declara. Com o default
 * antigo ele reprova com o nome do campo que sumiu; com o novo (`["ph",
 * "fbc","fbp"]` / `["ph"]`) fecha exato. A paridade vale nos dois estados do
 * opt-in do Google — sem ele o payload de hoje não leva `ph` nenhum, e é o
 * `telefoneDoEvento`, a mesma régua do envio, que diz isso.
 */
import { regraDeConversaoMeta, regraDeConversaoGoogle } from "../helpers/regra-de-conversao";

const ORG = "11111111-1111-4111-8111-111111111111";

const credencialDaMeta: CredencialDeConversao = {
  datasetId: "123456789012345",
  accessToken: "tok",
  testEventCode: null,
};

const FBC = "fb.1.1700000000000.1234567890";
const FBP = "fb.2.1700000000000.9876543210";
const TELEFONE = "5511988887777";

/** O lead que veio pela PÁGINA: sem `ctwa_clid`, com os cookies do pixel. */
const conversaoDaPagina: ConversaoOffline = {
  organizationId: ORG,
  leadId: "22222222-2222-4222-8222-222222222222",
  evento: "MetaEtapa:33333333-3333-4333-8333-333333333333",
  eventoId: "22222222-2222-4222-8222-222222222222:MetaEtapa:33333333-3333-4333-8333-333333333333",
  ocorridoEm: new Date("2026-11-30T12:00:00Z"),
  cliqueDeOrigem: "",
  identidadeDoNavegador: { fbc: FBC, fbp: FBP },
  telefone: TELEFONE,
  valorCentavos: null,
  moeda: "BRL",
};

describe("a regra pré-existente declara exatamente o payload de hoje (CR do #5484)", () => {
  it("META: coluna ausente lê o OBJETO do `user_data` de hoje, campo a campo", () => {
    // A regra que existia antes da #5391 (a coluna vem `null` do banco).
    const regra = regraDeConversaoMeta({
      id: "44444444-4444-4444-8444-444444444444",
      stageId: "33333333-3333-4333-8333-333333333333",
      metaEvent: "QualifiedLead",
      identificadores: null as unknown as string[],
    });

    // O payload de hoje é a montagem do transporte, não uma lista paralela.
    const payloadDeHoje = montarUserData(credencialDaMeta, conversaoDaPagina);
    const vocabulario = valoresDosIdentificadores("meta");
    const camposHoje = Object.fromEntries(
      Object.entries(payloadDeHoje).filter(([chave]) => vocabulario.includes(chave)),
    );

    // OBJETO contra OBJETO, campo a campo: nem campo a mais (o default virou
    // escolha nova), nem a menos (o default não pode apagar o que já sai).
    expect([...regra.identificadores].sort()).toEqual(Object.keys(camposHoje).sort());
    expect(regra.identificadores).toContain("ph");
    expect(payloadDeHoje.ph).toEqual([telefoneDoEventoHash(TELEFONE)]);
    expect(payloadDeHoje.fbc, "o default antigo sumia com o fbc do lead da página").toBe(FBC);
    expect(payloadDeHoje.fbp, "o default antigo sumia com o fbp do lead da página").toBe(FBP);
  });

  it("GOOGLE: coluna ausente lê o telefone que o opt-in já liga hoje, nos dois estados", () => {
    const regraSemEscolha = () =>
      regraDeConversaoGoogle({
        id: "55555555-5555-5555-8555-555555555555",
        stageId: "33333333-3333-4333-8333-333333333333",
        identificadores: null as unknown as string[],
      });

    // Com o opt-in, o payload de HOJE leva o telefone em hash — com o default
    // antigo (`[]`) a regra pré-existente declarava vazio e o campo sumia da
    // leitura com 200 no lugar.
    expect(telefoneDoEvento(true, TELEFONE)).toMatch(/^[0-9a-f]{64}$/);
    expect(regraSemEscolha().identificadores).toEqual(["ph"]);
    // Sem o opt-in o payload não leva `ph` nenhum, e a declaração não acrescenta
    // nada que o transporte não mande: quem liga é a conexão, não a regra.
    expect(telefoneDoEvento(false, TELEFONE)).toBeNull();
    // O default pedir `ph` é inerte sem o opt-in: a paridade é do objeto que
    // sai, e ele continua sem `userIdentifiers` quando `enviarTelefone` é falso.
    expect(regraSemEscolha().identificadores).toEqual(["ph"]);
    expect(regraSemEscolha().identificadoresExigidos).toEqual([]);
  });

  it("a migration e o espelho carregam o default novo e o comentário honesto", () => {
    const daIssue = readdirSync(join(RAIZ, "supabase", "migrations"))
      .filter((f) => f.includes("identificadores_da_conversao"));
    expect(daIssue).toHaveLength(1);
    const migracao = readFileSync(join(RAIZ, "supabase", "migrations", daIssue[0] ?? ""), "utf8");
    const espelho = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    for (const texto of [migracao, espelho]) {
      expect(texto).toContain(
        `identificadores jsonb not null default '["ph","fbc","fbp"]'::jsonb`,
      );
      // A frase falsa que o CR pegou: `[]` no Google não era "nada muda" — era
      // o telefone sumindo da leitura da regra pré-existente.
      expect(texto, "o comentário da coluna não pode prometer o que o default não faz").not.toContain(
        "= nada muda",
      );
    }
    // O default do Google no espelho é `["ph"]`, e o `[]` que sobrou é só o do
    // exigido (sem mínimo = o comportamento de hoje, esse sim é honesto).
    expect(migracao.match(/identificadores jsonb not null default '\["ph"\]'::jsonb/g)).toHaveLength(1);
  });
});

/** Mesma regra de `montarUserData`: normaliza e SHA-256 (a função é privada). */
function telefoneDoEventoHash(telefone: string): string {
  return createHash("sha256").update(telefone.trim().toLowerCase()).digest("hex");
}
