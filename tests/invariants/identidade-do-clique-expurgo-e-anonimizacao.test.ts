import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { CHAVES_DE_COOKIES_DA_META } from "@/lib/plataformas-de-anuncio/meta/fbc";

import { GOV_ADMIN, GOV_AGENT_A, GOV_ORG, seedGov, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * A IDENTIDADE DO CLIQUE TEM PRAZO E SAI COM O CONTATO — #5391, fatia 4b.
 *
 * ─── O que este arquivo guarda ─────────────────────────────────────────────
 *
 * O clique da Meta (`meta_ads_click_refs`, migration 9681) passou a guardar o IP
 * e o navegador de quem clicou, e já guardava `fbc` e `fbp` no `query_raw`. Os
 * quatro identificam a pessoa e ficam ligados ao `contact_id`. Guardá-los sem
 * prazo e sem a saída da LGPD criaria o único lugar do banco em que anonimizar
 * ou excluir o contato devolve SUCESSO e o que o identifica continua legível: a
 * contagem fecha, o SLA D+15 é marcado como cumprido, e nada erra nem loga.
 *
 * Há três portas, e cada uma tem o seu bloco abaixo:
 *
 *   - o PRAZO: `fn_expurgar_identidade_do_clique_vencida` redige o clique com
 *     mais de 90 dias E, sem olhar a idade, o clique cujo contato já está
 *     anonimizado (o cron `data-retention` a chama em lotes);
 *   - a ANONIMIZAÇÃO: o gatilho `trg_contacts_anonimizado_limpa_identidade_do_clique`
 *     roda na virada de `contacts.is_anonymized`, a porta por onde passam o
 *     pedido formal, o botão da ficha e qualquer caminho que venha (a 0391);
 *   - a EXCLUSÃO: o gatilho `trg_contacts_excluido_limpa_identidade_do_clique`
 *     roda ANTES do delete, porque a FK é `on delete set null` e, depois dela, o
 *     clique já não saberia de quem é.
 *
 * ─── O casamento tardio e a contagem honesta ───────────────────────────────
 *
 * O gatilho da anonimização só vê o que JÁ está ligado à ficha no instante da
 * virada. O clique que casa DEPOIS dela (`casarClickRef`: o `[ref:]` chega numa
 * mensagem posterior, e o UPDATE grava `contact_id`) nasce com identidade e fica
 * legível até o prazo, e o backfill só roda a cada atualização. Por isso o
 * expurgo diário também redige, sem olhar a idade, o clique de contato já
 * anonimizado (bloco "expurgo e contato anonimizado").
 *
 * E o UPDATE do expurgo repete o predicado de identidade: duas rodadas sobre o
 * mesmo lote não podem contar a mesma linha duas vezes, porque é essa contagem
 * que o cron registra e o SLA da LGPD cita (bloco "contagem honesta").
 *
 * ─── As duas metades, e por que as duas ────────────────────────────────────
 *
 * Cada caso confere o que SAI (IP, navegador, `fbc`, `fbp`) e o que FICA (a
 * linha, o token, a UTM, o `fbclid`, o `contact_id`). Um teste que só provasse
 * que a identidade some ficaria verde com um expurgo que APAGASSE a linha — e a
 * atribuição histórica, que precisa do token e da UTM, iria junto.
 *
 * Todo "depois" tem um "antes" ao lado: sem o controle positivo, um clique que o
 * seed não gravou deixaria a asserção verde por ausência de dado. O vizinho
 * (outro contato, outra organização, clique sem dono) é o controle negativo de
 * um `update` sem filtro.
 *
 * ─── Por que cada papel tem o seu caso ─────────────────────────────────────
 *
 * O helper `sql()` roda como superusuário e esconde privilégio faltando. A
 * exclusão é o caso que dói: `fn_apagar_contato_com_historico` é `security
 * invoker` e roda como `authenticated`, que não tem privilégio nenhum na tabela
 * de cliques. Se a função do gatilho deixasse de ser `security definer`, TODA
 * exclusão de contato pela tela passaria a falhar com 42501 e o teste de
 * superusuário continuaria verde. Por isso a virada da flag e a exclusão rodam
 * também sob `set local role service_role` e `set local role authenticated`, e
 * cada caso diz POR QUAL PORTA entrou e prova que mexeu em 1 linha: um UPDATE
 * que a RLS filtra afeta 0 linhas e deixaria o teste vazio.
 *
 * ─── O que NÃO está aqui ───────────────────────────────────────────────────
 *
 * A rota que grava o clique, o envio que o lê, o cron que chama o expurgo e a
 * exportação do titular são da camada de aplicação e têm os testes deles. Aqui
 * se mede só o banco.
 *
 * Dados sintéticos: IPs dos blocos de documentação (192.0.2.0/24 e
 * 2001:db8::/32) e navegador inventado. Nada de pessoa real.
 */

beforeAll(seedGov);

const RAIZ = join(__dirname, "..", "..");
const MIGRATION = join(
  RAIZ,
  "supabase",
  "migrations",
  "20261210112154_9681_identidade_do_clique.sql",
);
const BASELINE = join(RAIZ, "supabase", "baseline.sql");
/** O cabeçalho do apêndice da 9681 no baseline: onde começa o texto que o self-host aplica. */
const MARCA_DO_APENDICE = "-- ---- identidade do clique:";

/** O texto do apêndice da 9681 no baseline, do cabeçalho dele até o cabeçalho do apêndice seguinte. */
function apendiceDoBaseline(): string {
  const baseline = readFileSync(BASELINE, "utf8").replace(/\r\n/g, "\n");
  const inicio = baseline.indexOf(MARCA_DO_APENDICE);
  expect(inicio, "o apêndice da 9681 não está no baseline").toBeGreaterThan(-1);
  expect(
    baseline.indexOf(MARCA_DO_APENDICE, inicio + 1),
    "o apêndice da 9681 está duas vezes no baseline",
  ).toBe(-1);
  const fim = baseline.indexOf("\n-- ---- ", inicio + MARCA_DO_APENDICE.length);
  return baseline.slice(inicio, fim === -1 ? undefined : fim);
}

/** Prefixo próprio deste arquivo: o banco é compartilhado, o namespace não. */
const ID = (n: number) => `1d3c0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CONTATO = ID(1);
const VIZINHO = ID(2);
const OUTRA_ORG = ID(3);
const CONTATO_DA_OUTRA_ORG = ID(4);
const CLIQUE = (n: number) => ID(100 + n);

const IPV4 = "192.0.2.10";
const IPV6 = "2001:db8::10";
const NAVEGADOR = "Mozilla/5.0 (X11; Linux x86_64) NavegadorSintetico/1.0";
const FBC = "fb.1.1700000000000.FbcSintetico";
const FBP = "fb.1.1700000000000.1234567890";
const FBCLID = "FbclidSintetico";
const UTM = { utm_source: "meta", utm_campaign: "campanha-sintetica" };
/** O `query_raw` depois da redação: tudo o que não é cookie da Meta. */
const QUERY_SEM_COOKIES = { ...UTM, fbclid: FBCLID };
const NULO = "<nulo>";
/** A forma que o app nunca grava e a coluna aceita: um jsonb ESCALAR. */
const ESCALAR = `'"fbc"'::jsonb`;

const json = (valor: unknown) => `'${JSON.stringify(valor)}'::jsonb`;

/** O que se sabe de um clique, dentro e fora do banco. */
interface Estado {
  /** `undefined` = o padrão (IPv4); `null` = sem IP. */
  ip?: string | null;
  /** `undefined` = o padrão; `null` = sem navegador. */
  navegador?: string | null;
  /** `fbc` e `fbp` dentro do `query_raw`. Padrão: sim. */
  cookies?: boolean;
  /** `undefined` = o titular do cenário; `null` = clique sem contato. */
  contato?: string | null;
  /** `false` = só reservado pela inferência por horário (`matched_at` nulo). */
  casado?: boolean;
}

interface Clique extends Estado {
  n: number;
  /** Idade do clique, como intervalo do Postgres: `"91 days"`. */
  idade: string;
  org?: string;
  /** O `query_raw` INTEIRO, em SQL, para as formas que o app nunca grava. */
  queryRaw?: string;
}

function inserir(c: Clique): string {
  const contato = c.contato === undefined ? CONTATO : c.contato;
  const ip = c.ip === undefined ? IPV4 : c.ip;
  const navegador = c.navegador === undefined ? NAVEGADOR : c.navegador;
  const queryRaw =
    c.queryRaw ??
    json({ ...QUERY_SEM_COOKIES, ...((c.cookies ?? true) ? { fbc: FBC, fbp: FBP } : {}) });
  return `insert into public.meta_ads_click_refs
      (id, organization_id, contact_id, token, utm, query_raw, created_at, matched_at,
       client_ip_address, client_user_agent)
    values ('${CLIQUE(c.n)}', '${c.org ?? GOV_ORG}', ${contato === null ? "null" : `'${contato}'`},
      'tok-${c.n}', ${json(UTM)}, ${queryRaw},
      now() - interval '${c.idade}',
      ${(c.casado ?? true) ? `now() - interval '${c.idade}' + interval '1 minute'` : "null"},
      ${ip === null ? "null" : `'${ip}'::inet`},
      ${navegador === null ? "null" : `'${navegador}'`});`;
}

/**
 * O clique como o banco o guarda, numa linha só. `<linha ausente>` quando o
 * clique sumiu: é o que um expurgo que APAGA em vez de redigir deixaria à vista.
 * Só para `query_raw` OBJETO: o `-` aborta num escalar (para esse, `bruto`).
 */
function retrato(rotulo: string, n: number): string {
  return `select '${rotulo}=' || coalesce((
      select concat_ws('|',
        coalesce(host(client_ip_address), '${NULO}'),
        coalesce(client_user_agent, '${NULO}'),
        coalesce(query_raw->>'fbc', '${NULO}'),
        coalesce(query_raw->>'fbp', '${NULO}'),
        token,
        coalesce(contact_id::text, '${NULO}'),
        (matched_at is not null)::text,
        (utm = ${json(UTM)})::text,
        ((query_raw - 'fbc' - 'fbp') = ${json(QUERY_SEM_COOKIES)})::text)
        from public.meta_ads_click_refs where id = '${CLIQUE(n)}'), '<linha ausente>');`;
}

/** O IP e o `query_raw` crus de um clique, para o caso em que ele é um escalar. */
function bruto(rotulo: string, n: number): string {
  return `select '${rotulo}=' || coalesce((
      select coalesce(host(client_ip_address), '${NULO}') || '|' || query_raw::text
        from public.meta_ads_click_refs where id = '${CLIQUE(n)}'), '<linha ausente>');`;
}

/** O retrato de um clique tal como foi inserido, na mesma ordem de `retrato`. */
function intacto(n: number, e: Estado = {}): string {
  const cookies = e.cookies ?? true;
  return [
    e.ip === undefined ? IPV4 : (e.ip ?? NULO),
    e.navegador === undefined ? NAVEGADOR : (e.navegador ?? NULO),
    cookies ? FBC : NULO,
    cookies ? FBP : NULO,
    `tok-${n}`,
    e.contato === undefined ? CONTATO : (e.contato ?? NULO),
    String(e.casado ?? true),
    "true", // a UTM da coluna segue igual
    "true", // o resto do query_raw (UTM e fbclid) segue igual
  ].join("|");
}

/** O mesmo clique depois da redação: a identidade foi, o resto ficou. */
function redigido(n: number, e: Estado = {}): string {
  return intacto(n, { ...e, ip: null, navegador: null, cookies: false });
}

/** O valor da linha `chave=...` que o script imprimiu. */
function valor(saida: string, chave: string): string {
  const linha = saida.split("\n").find((l) => l.startsWith(`${chave}=`));
  if (linha === undefined) throw new Error(`a saída não tem "${chave}=": ${saida}`);
  return linha.slice(chave.length + 1);
}

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

/** Dentro de um `begin`: roda `corpo` como service_role e volta ao superusuário. */
const comoServico = (corpo: string): string => `set local role service_role;
  ${corpo}
  reset role;`;

/**
 * Dentro de um `begin`: roda `corpo` na sessão de um membro, com as claims do JWT
 * montadas como nos irmãos (`sub`, `aal` e `role`), e volta ao superusuário. Sem
 * as claims, `auth.uid()` é nulo, a RLS filtra tudo e o DML afeta 0 linhas.
 */
const comoMembro = (userId: string, corpo: string): string => `set local role authenticated;
  select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, aal: "aal2", role: "authenticated" })}', true);
  ${corpo}
  reset role;`;

const titular = `insert into public.contacts(id, organization_id, display_name)
    values ('${CONTATO}', '${GOV_ORG}', 'Titular sintetico');`;
const outraOrganizacao = `insert into public.organizations (id, slug, legal_name, display_name)
    values ('${OUTRA_ORG}', 'identidade-do-clique-outra', 'Outra Org Sintetica', 'Outra Org');
  insert into public.contacts(id, organization_id, display_name)
    values ('${CONTATO_DA_OUTRA_ORG}', '${OUTRA_ORG}', 'Contato da outra org sintetico');`;
const EXPURGAR = "public.fn_expurgar_identidade_do_clique_vencida";
const ANONIMIZAR_CONTATO = `update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${CONTATO}'`;

describe("identidade do clique: as colunas, a trava do navegador e os índices", () => {
  it("as duas colunas existem, anuláveis, com o tipo do contrato", () => {
    const out = sql(`select column_name || '=' || data_type || ':' || is_nullable
        from information_schema.columns
       where table_schema = 'public' and table_name = 'meta_ads_click_refs'
         and column_name in ('client_ip_address', 'client_user_agent')
       order by 1;`);
    expect(out).toContain("client_ip_address=inet:YES");
    expect(out).toContain("client_user_agent=text:YES");
  });

  it("IPv6 fica IPv6: o tipo guarda o endereço como chegou, sem conversão", () => {
    const out = sql(`begin;
      ${inserir({ n: 1, idade: "1 day", contato: null, ip: IPV6 })}
      select 'ip=' || host(client_ip_address) || ':' || family(client_ip_address)
        from public.meta_ads_click_refs where id = '${CLIQUE(1)}';
      rollback;`);
    expect(valor(out, "ip")).toBe(`${IPV6}:6`);
  });

  const comNavegador = (navegadorSql: string) => `insert into public.meta_ads_click_refs
      (id, organization_id, token, utm, client_user_agent)
      values ('${CLIQUE(1)}', '${GOV_ORG}', 'tok-1', ${json(UTM)}, ${navegadorSql});`;

  it.each([
    ["vazio", "''"],
    ["com 513 caracteres", "repeat('a', 513)"],
  ])("o banco recusa o navegador %s", (_nome, navegadorSql) => {
    const erro = erroDe(`begin; ${comNavegador(navegadorSql)} rollback;`);
    expect(erro, "o banco aceitou um navegador fora de 1 a 512 caracteres").not.toBeNull();
    expect(erro).toContain("meta_ads_click_refs_client_user_agent_check");
  });

  it.each([
    ["com 1 caractere", "'a'"],
    ["com 512 caracteres", "repeat('a', 512)"],
    ["nulo", "null"],
  ])("o banco aceita o navegador %s", (_nome, navegadorSql) => {
    const out = sql(`begin; ${comNavegador(navegadorSql)}
      select 'gravou=' || count(*) from public.meta_ads_click_refs where id = '${CLIQUE(1)}';
      rollback;`);
    expect(valor(out, "gravou")).toBe("1");
  });

  it("o índice do expurgo existe e é PARCIAL: só guarda o clique que ainda carrega identidade", () => {
    const definicao = sql(`select indexdef from pg_indexes
       where schemaname = 'public' and indexname = 'meta_ads_click_refs_identidade_idx';`);
    expect(definicao, "o índice meta_ads_click_refs_identidade_idx não existe").not.toBe("");
    expect(definicao).toContain("(created_at)");
    expect(definicao).toMatch(/WHERE/);
    expect(definicao).toContain("client_ip_address IS NOT NULL");
    expect(definicao).toContain("client_user_agent IS NOT NULL");
    // o ramo dos cookies leva a guarda de forma DENTRO do predicado
    expect(definicao).toContain("jsonb_typeof(query_raw) = 'object'::text");
  });

  it("o índice por contato existe e é parcial: serve à ação da FK, aos dois gatilhos e ao backfill", () => {
    const definicao = sql(`select indexdef from pg_indexes
       where schemaname = 'public' and indexname = 'meta_ads_click_refs_contact_idx';`);
    expect(definicao, "o índice meta_ads_click_refs_contact_idx não existe").not.toBe("");
    expect(definicao).toContain("(contact_id)");
    expect(definicao).toContain("WHERE (contact_id IS NOT NULL)");
  });
});

describe("expurgo de 90 dias: REDIGE a identidade e guarda o resto", () => {
  it("o clique de 91 dias perde IP, navegador, fbc e fbp e mantém UTM, fbclid, token e contato; o de 89 fica", () => {
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "91 days" })}
      ${inserir({ n: 2, idade: "89 days" })}
      ${inserir({ n: 3, idade: "120 days", ip: IPV6, casado: false })}
      ${retrato("antes1", 1)}
      ${retrato("antes3", 3)}
      select 'redigidas=' || ${EXPURGAR}();
      ${retrato("depois1", 1)}
      ${retrato("depois2", 2)}
      ${retrato("depois3", 3)}
      select 'linhas=' || count(*) from public.meta_ads_click_refs
        where id in ('${CLIQUE(1)}', '${CLIQUE(2)}', '${CLIQUE(3)}');
      rollback;`);
    // controle positivo: sem a identidade semeada, "redigido" passaria por vazio
    expect(valor(out, "antes1")).toBe(intacto(1));
    expect(valor(out, "antes3")).toBe(intacto(3, { ip: IPV6, casado: false }));
    expect(valor(out, "redigidas")).toBe("2");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(intacto(2));
    // o clique só reservado pela inferência por horário também vence com o prazo
    expect(valor(out, "depois3")).toBe(redigido(3, { casado: false }));
    // REDIGE, não apaga: as três linhas continuam lá
    expect(valor(out, "linhas")).toBe("3");
  });

  it("o prazo é da instalação: o clique vencido de OUTRA organização também é redigido", () => {
    const out = sql(`begin; ${titular} ${outraOrganizacao}
      ${inserir({ n: 1, idade: "91 days" })}
      ${inserir({ n: 2, idade: "91 days", org: OUTRA_ORG, contato: CONTATO_DA_OUTRA_ORG })}
      select 'redigidas=' || ${EXPURGAR}();
      ${retrato("depois1", 1)}
      ${retrato("depois2", 2)}
      rollback;`);
    expect(valor(out, "redigidas")).toBe("2");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(redigido(2, { contato: CONTATO_DA_OUTRA_ORG }));
  });

  it("o clique que só tem fbc/fbp também é redigido; o que não tem identidade não conta, e repetir devolve 0", () => {
    const soCookies = { ip: null, navegador: null } as const;
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "91 days", ...soCookies })}
      ${inserir({ n: 2, idade: "91 days", ...soCookies, cookies: false })}
      ${retrato("antes1", 1)}
      select 'primeira=' || ${EXPURGAR}();
      ${retrato("depois1", 1)}
      ${retrato("depois2", 2)}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    expect(valor(out, "antes1")).toBe(intacto(1, soCookies));
    expect(valor(out, "primeira")).toBe("1");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(intacto(2, { ...soCookies, cookies: false }));
    expect(valor(out, "segunda")).toBe("0");
  });

  it("TODAS as chaves de CHAVES_DE_COOKIES_DA_META saem do query_raw, e as que não são cookie ficam", () => {
    const cookies = Object.fromEntries(CHAVES_DE_COOKIES_DA_META.map((k) => [k, `valor-de-${k}`]));
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "91 days", ip: null, navegador: null, queryRaw: json({ ...QUERY_SEM_COOKIES, ...cookies }) })}
      select 'redigidas=' || ${EXPURGAR}();
      select 'query=' || query_raw::text from public.meta_ads_click_refs where id = '${CLIQUE(1)}';
      rollback;`);
    // o clique só tinha cookie como identidade: a linha SÓ foi pega por causa deles
    expect(valor(out, "redigidas")).toBe("1");
    expect(JSON.parse(valor(out, "query")) as unknown).toEqual(QUERY_SEM_COOKIES);
  });

  it.each([[30], [0], [-7]])(
    "pedir %i dias continua aplicando 90: o clique de 60 dias fica e o de 91 sai",
    (pedido) => {
      const out = sql(`begin; ${titular}
        ${inserir({ n: 1, idade: "60 days" })}
        ${inserir({ n: 2, idade: "91 days" })}
        select 'redigidas=' || ${EXPURGAR}(${pedido});
        ${retrato("depois1", 1)}
        ${retrato("depois2", 2)}
        rollback;`);
      expect(valor(out, "redigidas")).toBe("1");
      expect(valor(out, "depois1")).toBe(intacto(1));
      expect(valor(out, "depois2")).toBe(redigido(2));
    },
  );

  it("um prazo MAIOR que 90 é respeitado: com 365 o clique de 91 dias fica", () => {
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "91 days" })}
      ${inserir({ n: 2, idade: "400 days" })}
      select 'redigidas=' || ${EXPURGAR}(365);
      ${retrato("depois1", 1)}
      ${retrato("depois2", 2)}
      rollback;`);
    expect(valor(out, "redigidas")).toBe("1");
    expect(valor(out, "depois1")).toBe(intacto(1));
    expect(valor(out, "depois2")).toBe(redigido(2));
  });

  it("o limite por lote é respeitado, e o dreno chega a zero", () => {
    const cliques = [1, 2, 3, 4, 5];
    const ids = cliques.map((n) => `'${CLIQUE(n)}'`).join(", ");
    const out = sql(`begin; ${titular}
      ${cliques.map((n) => inserir({ n, idade: "91 days" })).join("\n")}
      select 'lote1=' || ${EXPURGAR}(null, 2);
      select 'resta1=' || count(*) from public.meta_ads_click_refs
        where id in (${ids}) and client_ip_address is not null;
      select 'lote2=' || ${EXPURGAR}(null, 2);
      select 'lote3=' || ${EXPURGAR}(null, 2);
      select 'lote4=' || ${EXPURGAR}(null, 2);
      select 'resta4=' || count(*) from public.meta_ads_click_refs
        where id in (${ids}) and client_ip_address is not null;
      rollback;`);
    expect(valor(out, "lote1")).toBe("2");
    expect(valor(out, "resta1")).toBe("3");
    expect(valor(out, "lote2")).toBe("2");
    expect(valor(out, "lote3")).toBe("1");
    expect(valor(out, "lote4")).toBe("0");
    expect(valor(out, "resta4")).toBe("0");
  });

  it("o limite tem piso de 1: pedir 0 ou menos redige um por vez, não trava nem redige tudo", () => {
    const out = sql(`begin; ${titular}
      ${[1, 2, 3].map((n) => inserir({ n, idade: "91 days" })).join("\n")}
      select 'zero=' || ${EXPURGAR}(null, 0);
      select 'negativo=' || ${EXPURGAR}(null, -3);
      rollback;`);
    expect(valor(out, "zero")).toBe("1");
    expect(valor(out, "negativo")).toBe("1");
  });

  it("o limite tem teto de 10000: 10002 cliques vencidos, um lote, 2 sobram", () => {
    const out = sql(`begin;
      insert into public.meta_ads_click_refs
        (organization_id, token, utm, created_at, client_ip_address)
      select '${GOV_ORG}', 'massa-' || g, ${json(UTM)}, now() - interval '91 days', '${IPV4}'::inet
        from generate_series(1, 10002) g;
      select 'lote=' || ${EXPURGAR}(null, 1000000);
      select 'sobram=' || count(*) from public.meta_ads_click_refs
        where organization_id = '${GOV_ORG}' and token like 'massa-%' and client_ip_address is not null;
      rollback;`);
    expect(valor(out, "lote")).toBe("10000");
    expect(valor(out, "sobram")).toBe("2");
  });
});

describe("query_raw escalar: o expurgo não aborta o lote e o dreno converge", () => {
  /**
   * R1 tem IP e `query_raw = '"fbc"'`; R2 não tem IP e tem o mesmo `query_raw`. O
   * `?|` casa o escalar `"fbc"` como se fosse chave, e o `-` aborta num escalar
   * (`cannot delete from scalar`). As duas guardas juntas resolvem:
   *   - sem a do SET, o lote inteiro aborta;
   *   - sem a do predicado, R2 fica selecionada para sempre e a 2ª chamada
   *     devolve 1, não 0: o dreno nunca converge;
   *   - com a guarda como `and` EXTERNO de todo o predicado, R1 nunca é
   *     redigida e o IP dela fica para sempre.
   */
  const R1 = (n: number, idade: string, extra: Partial<Clique> = {}) =>
    inserir({ n, idade, navegador: null, queryRaw: ESCALAR, ...extra });
  const R2 = (n: number, idade: string, extra: Partial<Clique> = {}) =>
    inserir({ n, idade, ip: null, navegador: null, queryRaw: ESCALAR, ...extra });

  it("R1 (IP + escalar) e R2 (só escalar), com mais de 90 dias: a 1ª chamada devolve 1 sem erro e a 2ª devolve 0", () => {
    const out = sql(`begin; ${titular}
      ${R1(1, "120 days")}
      ${R2(2, "120 days")}
      ${bruto("antes1", 1)}
      ${bruto("antes2", 2)}
      select 'primeira=' || ${EXPURGAR}();
      ${bruto("meio1", 1)}
      ${bruto("meio2", 2)}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    expect(valor(out, "antes1")).toBe(`${IPV4}|"fbc"`);
    expect(valor(out, "antes2")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "primeira")).toBe("1");
    // o IP de R1 saiu, e o escalar fica como está: o `-` nunca chegou a rodar nele
    expect(valor(out, "meio1")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "meio2")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "segunda")).toBe("0");
  });

  it("o escalar no meio de um lote de cliques normais não derruba os normais", () => {
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "91 days" })}
      ${R1(2, "120 days")}
      ${R2(3, "120 days")}
      ${inserir({ n: 4, idade: "92 days" })}
      select 'redigidas=' || ${EXPURGAR}();
      ${retrato("depois1", 1)}
      ${retrato("depois4", 4)}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    expect(valor(out, "redigidas")).toBe("3");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois4")).toBe(redigido(4));
    expect(valor(out, "segunda")).toBe("0");
  });

  it("o WHERE do lote implica o predicado do índice parcial: o planner usa o índice", () => {
    const corpo = sql(`select prosrc from pg_proc
       where oid = 'public.fn_expurgar_identidade_do_clique_vencida(int,int)'::regprocedure;`);
    // O WHERE INTEIRO do lote, como está no corpo (a identidade E o prazo-ou-contato-anonimizado),
    // com os 90 dias no lugar de `v_dias`. Pegar só um pedaço dele deixaria o teste verde com a
    // forma errada ao redor: a identidade DENTRO do `or` não implica o predicado do índice.
    const where =
      /from public\.meta_ads_click_refs r\s+where\s+([\s\S]*?)\s+order by created_at/.exec(
        corpo,
      )?.[1];
    expect(where, "não achei o WHERE do lote no corpo do expurgo").toBeDefined();
    expect(where, "o WHERE do lote perdeu o ramo do contato anonimizado").toContain(
      "is_anonymized",
    );
    const plano = sql(`begin;
      set local enable_seqscan = off;
      explain (costs off) select r.id from public.meta_ads_click_refs r
       where ${(where ?? "false").replace(/v_dias/g, "90")}
       order by created_at limit 10;
      rollback;`);
    expect(
      plano,
      "o WHERE do lote deixou de implicar o predicado do índice parcial: a identidade tem de ser um " +
        "conjunto E do WHERE, ao pé da letra, e não ficar dentro do `or` do prazo",
    ).toContain("meta_ads_click_refs_identidade_idx");
  });
});

describe("expurgo e contato anonimizado: a identidade sai sem esperar o prazo, mesmo a do clique que chega depois da virada", () => {
  /**
   * O gatilho da anonimização limpa os cliques que JÁ são do contato no instante da
   * virada. O que liga um clique ao contato DEPOIS dela escapa dele: o casamento tardio
   * (`casarClickRef` grava `contact_id` e `matched_at` quando o `[ref:]` chega numa
   * mensagem posterior) e a reserva da inferência por horário. Cada forma abaixo
   * reproduz um desses caminhos com o comando que o app usa, e a PRÓXIMA chamada do
   * expurgo tem de redigir o clique e CONTÁ-LO; repetir devolve 0.
   *
   * Sem esta regra o IP e o navegador desse clique ficariam legíveis até o prazo de 90
   * dias, num contato que a LGPD já deu por anonimizado.
   */
  const JA_LIGADO = `${ANONIMIZAR_CONTATO};
    ${inserir({ n: 1, idade: "1 day" })}`;
  const CASADO_TARDE = `${inserir({ n: 1, idade: "1 day", contato: null, casado: false })}
    ${ANONIMIZAR_CONTATO};
    update public.meta_ads_click_refs set contact_id = '${CONTATO}', matched_at = now()
     where id = '${CLIQUE(1)}' and matched_at is null;`;
  const RESERVADO_TARDE = `${inserir({ n: 1, idade: "1 day", contato: null, casado: false })}
    ${ANONIMIZAR_CONTATO};
    update public.meta_ads_click_refs set contact_id = '${CONTATO}'
     where id = '${CLIQUE(1)}' and matched_at is null and contact_id is null;`;

  it.each<{ nome: string; preparar: string; estado: Estado }>([
    { nome: "gravado já ligado ao contato, depois da virada", preparar: JA_LIGADO, estado: {} },
    {
      nome: "casado depois da virada (casarClickRef: contact_id e matched_at no UPDATE)",
      preparar: CASADO_TARDE,
      estado: {},
    },
    {
      nome: "reservado depois da virada pela inferência por horário (contact_id, sem matched_at)",
      preparar: RESERVADO_TARDE,
      estado: { casado: false },
    },
  ])(
    "clique $nome: a próxima chamada do expurgo o redige e o conta, e a seguinte devolve 0",
    ({ preparar, estado }) => {
      const out = sql(`begin; ${titular}
        ${preparar}
        ${retrato("antes", 1)}
        select 'primeira=' || ${EXPURGAR}();
        ${retrato("depois", 1)}
        select 'segunda=' || ${EXPURGAR}();
        rollback;`);
      // controle positivo: o clique chegou ao contato anonimizado COM identidade, e o gatilho não o limpou
      expect(valor(out, "antes")).toBe(intacto(1, estado));
      expect(valor(out, "primeira")).toBe("1");
      expect(valor(out, "depois")).toBe(redigido(1, estado));
      expect(valor(out, "segunda")).toBe("0");
    },
  );

  it("sob service_role (o papel do cron data-retention) o resultado é o mesmo: ler o contato não depende de quem chama", () => {
    const out = sql(`begin; ${titular}
      ${CASADO_TARDE}
      ${retrato("antes", 1)}
      ${comoServico(`select 'primeira=' || ${EXPURGAR}();`)}
      ${retrato("depois", 1)}
      ${comoServico(`select 'segunda=' || ${EXPURGAR}();`)}
      rollback;`);
    expect(valor(out, "antes")).toBe(intacto(1));
    expect(valor(out, "primeira")).toBe("1");
    expect(valor(out, "depois")).toBe(redigido(1));
    expect(valor(out, "segunda")).toBe("0");
  });

  it("só o clique do contato anonimizado: o do vizinho, o de outra organização com o mesmo contact_id, o sem dono e o sem identidade ficam como estão", () => {
    const semIdentidade = { ip: null, navegador: null, cookies: false } as const;
    const out = sql(`begin; ${titular} ${outraOrganizacao}
      insert into public.contacts(id, organization_id, display_name)
        values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
      ${ANONIMIZAR_CONTATO};
      ${inserir({ n: 1, idade: "1 day" })}
      ${inserir({ n: 2, idade: "1 day", contato: VIZINHO })}
      ${inserir({ n: 3, idade: "1 day", org: OUTRA_ORG })}
      ${inserir({ n: 4, idade: "1 day", contato: null })}
      ${inserir({ n: 5, idade: "1 day", ...semIdentidade })}
      ${[1, 2, 3, 4, 5].map((n) => retrato(`antes${n}`, n)).join("\n")}
      select 'primeira=' || ${EXPURGAR}();
      ${[1, 2, 3, 4, 5].map((n) => retrato(`depois${n}`, n)).join("\n")}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    // controle positivo: os cinco nasceram como o cenário diz
    expect(valor(out, "antes1")).toBe(intacto(1));
    expect(valor(out, "antes2")).toBe(intacto(2, { contato: VIZINHO }));
    expect(valor(out, "antes3")).toBe(intacto(3));
    expect(valor(out, "antes4")).toBe(intacto(4, { contato: null }));
    expect(valor(out, "antes5")).toBe(intacto(5, semIdentidade));
    // só o primeiro é contado: os outros quatro não têm o que redigir ou não são dele
    expect(valor(out, "primeira")).toBe("1");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(
      valor(out, "depois2"),
      "o clique de contato NÃO anonimizado foi redigido: o ramo novo olha a flag errada",
    ).toBe(intacto(2, { contato: VIZINHO }));
    expect(
      valor(out, "depois3"),
      "o clique de OUTRA organização com o mesmo contact_id foi redigido: falta a igualdade de organização",
    ).toBe(intacto(3));
    expect(valor(out, "depois4"), "o clique sem dono foi tocado").toBe(
      intacto(4, { contato: null }),
    );
    expect(valor(out, "depois5")).toBe(intacto(5, semIdentidade));
    expect(valor(out, "segunda")).toBe("0");
  });

  it("o escalar: R1 (IP + escalar) e R2 (só escalar) de contato anonimizado — a 1ª chamada devolve 1 sem erro e a 2ª devolve 0", () => {
    const out = sql(`begin; ${titular}
      ${ANONIMIZAR_CONTATO};
      ${inserir({ n: 1, idade: "1 day", navegador: null, queryRaw: ESCALAR })}
      ${inserir({ n: 2, idade: "1 day", ip: null, navegador: null, queryRaw: ESCALAR })}
      ${bruto("antes1", 1)}
      ${bruto("antes2", 2)}
      select 'primeira=' || ${EXPURGAR}();
      ${bruto("meio1", 1)}
      ${bruto("meio2", 2)}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    expect(valor(out, "antes1")).toBe(`${IPV4}|"fbc"`);
    expect(valor(out, "antes2")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "primeira")).toBe("1");
    expect(valor(out, "meio1")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "meio2")).toBe(`${NULO}|"fbc"`);
    // sem a guarda de forma no WHERE, R2 ficaria selecionada para sempre e isto devolveria 1
    expect(valor(out, "segunda")).toBe("0");
  });

  it("o limite por lote vale também aqui: 5 cliques, lotes de 2, e o dreno chega a zero", () => {
    const cliques = [1, 2, 3, 4, 5];
    const ids = cliques.map((n) => `'${CLIQUE(n)}'`).join(", ");
    const out = sql(`begin; ${titular}
      ${ANONIMIZAR_CONTATO};
      ${cliques.map((n) => inserir({ n, idade: "1 day" })).join("\n")}
      select 'lote1=' || ${EXPURGAR}(null, 2);
      select 'lote2=' || ${EXPURGAR}(null, 2);
      select 'lote3=' || ${EXPURGAR}(null, 2);
      select 'lote4=' || ${EXPURGAR}(null, 2);
      select 'resta=' || count(*) from public.meta_ads_click_refs
        where id in (${ids}) and client_ip_address is not null;
      rollback;`);
    expect(valor(out, "lote1")).toBe("2");
    expect(valor(out, "lote2")).toBe("2");
    expect(valor(out, "lote3")).toBe("1");
    expect(valor(out, "lote4")).toBe("0");
    expect(valor(out, "resta")).toBe("0");
  });

  it("os dois motivos juntos contam cada clique UMA vez, e quem não tem nenhum dos dois fica", () => {
    const out = sql(`begin; ${titular}
      insert into public.contacts(id, organization_id, display_name)
        values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
      ${ANONIMIZAR_CONTATO};
      ${inserir({ n: 1, idade: "120 days" })}
      ${inserir({ n: 2, idade: "1 day" })}
      ${inserir({ n: 3, idade: "91 days", contato: VIZINHO })}
      ${inserir({ n: 4, idade: "89 days", contato: VIZINHO })}
      select 'redigidas=' || ${EXPURGAR}();
      ${[1, 2, 3, 4].map((n) => retrato(`depois${n}`, n)).join("\n")}
      select 'segunda=' || ${EXPURGAR}();
      rollback;`);
    // o 1 vence E é de anonimizado; o 2 só é de anonimizado; o 3 só vence; o 4 não tem motivo
    expect(valor(out, "redigidas")).toBe("3");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(redigido(2));
    expect(valor(out, "depois3")).toBe(redigido(3, { contato: VIZINHO }));
    expect(valor(out, "depois4")).toBe(intacto(4, { contato: VIZINHO }));
    expect(valor(out, "segunda")).toBe("0");
  });

  it("o prazo maior não adia a anonimização: com 365 dias o clique de 1 dia do anonimizado sai e o de 91 dias de quem não é fica", () => {
    const out = sql(`begin; ${titular}
      insert into public.contacts(id, organization_id, display_name)
        values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
      ${ANONIMIZAR_CONTATO};
      ${inserir({ n: 1, idade: "1 day" })}
      ${inserir({ n: 2, idade: "91 days", contato: VIZINHO })}
      select 'redigidas=' || ${EXPURGAR}(365);
      ${retrato("depois1", 1)}
      ${retrato("depois2", 2)}
      rollback;`);
    expect(valor(out, "redigidas")).toBe("1");
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(intacto(2, { contato: VIZINHO }));
  });
});

describe("o clique que só guarda o navegador: o expurgo o alcança pelas duas portas", () => {
  /**
   * Sem IP e sem fbc/fbp, o navegador é a ÚNICA identidade do clique. O UPDATE do expurgo
   * repete o predicado de identidade: se ali faltar `r.client_user_agent`, o clique é
   * selecionado, não é atualizado, a contagem volta 0 e o navegador fica para sempre. Nos
   * outros casos do expurgo ele vem junto de IP ou cookie, que bastam para alcançar a linha.
   */
  const soNavegador = { ip: null, cookies: false } as const;

  it.each([
    { porta: "vencido há 91 dias", idade: "91 days", preparar: "" },
    {
      porta: "de 1 dia, de contato já anonimizado",
      idade: "1 day",
      preparar: `${ANONIMIZAR_CONTATO};`,
    },
  ])(
    "clique $porta: a 1ª chamada devolve 1 e zera o navegador, e a 2ª devolve 0",
    ({ idade, preparar }) => {
      const out = sql(`begin; ${titular}
        ${preparar}
        ${inserir({ n: 1, idade, ...soNavegador })}
        ${retrato("antes", 1)}
        select 'primeira=' || ${EXPURGAR}();
        ${retrato("depois", 1)}
        select 'segunda=' || ${EXPURGAR}();
        rollback;`);
      // controle positivo: o navegador estava lá, e era a única identidade
      expect(valor(out, "antes")).toBe(intacto(1, soNavegador));
      expect(valor(out, "primeira")).toBe("1");
      expect(valor(out, "depois")).toBe(redigido(1, soNavegador));
      expect(valor(out, "segunda")).toBe("0");
    },
  );
});

describe("o literal dos cookies na SQL é a constante do TypeScript", () => {
  /**
   * Cada `array['..','..']` do SQL que EXECUTA, como a lista de chaves entre aspas.
   *
   * Comentário não conta. O cabeçalho da migration cita o literal ao explicar a
   * forma da guarda do `query_raw`, e isso é documentação, não mais um lugar onde
   * a regra é aplicada. A primeira versão deste teste contava o texto cru e
   * reprovou pelo motivo errado, porque o comentário citava o literal uma vez a
   * mais que o SQL executável: bastaria reescrever o comentário para o teste
   * mudar de cor sem que o banco mudasse.
   * (A migration só tem comentário de linha inteira, sem `--` dentro de texto.)
   */
  function literaisDeArray(texto: string): string[][] {
    const executavel = texto.replace(/--[^\n]*/g, "");
    return [...executavel.matchAll(/array\s*\[([^\]]*)\]/gi)].map((m) =>
      [...(m[1] ?? "").matchAll(/'([^']*)'/g)].map((k) => k[1] ?? ""),
    );
  }
  const esperado = [...CHAVES_DE_COOKIES_DA_META];

  it("CONTROLE: a constante não está vazia e é o par que a SQL conhece", () => {
    expect(esperado).toEqual(["fbc", "fbp"]);
  });

  it.each([
    [
      "o corpo do expurgo",
      `select prosrc from pg_proc where oid = 'public.fn_expurgar_identidade_do_clique_vencida(int,int)'::regprocedure;`,
    ],
    [
      "o corpo da função dos gatilhos",
      `select prosrc from pg_proc where oid = 'public.fn_lgpd_limpar_identidade_do_clique()'::regprocedure;`,
    ],
    [
      "o índice parcial",
      `select indexdef from pg_indexes where indexname = 'meta_ads_click_refs_identidade_idx';`,
    ],
  ])("%s usa exatamente as chaves de CHAVES_DE_COOKIES_DA_META", (_nome, consulta) => {
    const literais = literaisDeArray(sql(consulta));
    expect(
      literais.length,
      "nenhum array[...] de cookies encontrado: o instrumento está cego",
    ).toBeGreaterThan(0);
    for (const chaves of literais) expect(chaves).toEqual(esperado);
  });

  it("a migration (índice, expurgo, gatilhos e backfill) usa o mesmo literal em todo lugar", () => {
    const literais = literaisDeArray(readFileSync(MIGRATION, "utf8"));
    // Os CINCO lugares onde a regra é aplicada, na ordem do arquivo:
    //   1. o predicado do índice parcial `meta_ads_click_refs_identidade_idx`;
    //   2. o WHERE do lote do expurgo (`fn_expurgar_identidade_do_clique_vencida`);
    //   3. a REVALIDAÇÃO no UPDATE do mesmo expurgo (a contagem honesta);
    //   4. o WHERE da limpeza dos gatilhos (`fn_lgpd_limpar_identidade_do_clique`);
    //   5. o WHERE do backfill ([5/5]).
    // Um sexto uso é decisão consciente: sobe esta contagem e diz qual é.
    expect(
      literais.length,
      "esperava 5 lugares com o literal dos cookies (índice, lote e revalidação do expurgo, gatilhos, backfill)",
    ).toBe(5);
    for (const chaves of literais) expect(chaves).toEqual(esperado);
  });
});

describe("anonimização do contato: a identidade sai de TODOS os cliques dele, por qualquer porta", () => {
  /**
   * O titular tem três cliques (casado, só reservado, só com navegador); ao lado
   * dele, o que NÃO pode ser tocado: o vizinho da mesma organização, o contato
   * de outra organização, o clique sem dono e — a linha que só o filtro de
   * organização separa — um clique de OUTRA organização com o mesmo `contact_id`.
   */
  const cenario = `${titular}
    insert into public.contacts(id, organization_id, display_name)
      values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
    ${outraOrganizacao}
    ${inserir({ n: 1, idade: "2 days" })}
    ${inserir({ n: 2, idade: "1 day", ip: IPV6, casado: false })}
    ${inserir({ n: 3, idade: "10 days", ip: null, cookies: false })}
    ${inserir({ n: 4, idade: "2 days", contato: VIZINHO })}
    ${inserir({ n: 5, idade: "2 days", org: OUTRA_ORG, contato: CONTATO_DA_OUTRA_ORG })}
    ${inserir({ n: 6, idade: "2 days", contato: null })}
    ${inserir({ n: 7, idade: "2 days", org: OUTRA_ORG })}`;
  const retratos = (momento: string) =>
    [1, 2, 3, 4, 5, 6, 7].map((n) => retrato(`${momento}${n}`, n)).join("\n");

  /** O que cada clique deve ser ANTES de qualquer coisa — o controle positivo do cenário. */
  const ANTES: ReadonlyArray<readonly [number, Estado]> = [
    [1, {}],
    [2, { ip: IPV6, casado: false }],
    [3, { ip: null, cookies: false }],
    [4, { contato: VIZINHO }],
    [5, { contato: CONTATO_DA_OUTRA_ORG }],
    [6, { contato: null }],
    [7, {}],
  ];

  function conferirAntes(out: string): void {
    for (const [n, estado] of ANTES) {
      expect(valor(out, `antes${n}`), `o clique ${n} nasceu diferente do cenário`).toBe(
        intacto(n, estado),
      );
    }
  }

  function conferirDepois(out: string): void {
    // quem é do titular nesta organização perde a identidade, casado ou não
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(redigido(2, { casado: false }));
    expect(valor(out, "depois3")).toBe(redigido(3));
    // quem NÃO é fica exatamente como estava
    expect(valor(out, "depois4"), "o clique do vizinho foi tocado").toBe(
      intacto(4, { contato: VIZINHO }),
    );
    expect(valor(out, "depois5"), "o clique do contato de outra organização foi tocado").toBe(
      intacto(5, { contato: CONTATO_DA_OUTRA_ORG }),
    );
    expect(valor(out, "depois6"), "o clique sem dono foi tocado").toBe(
      intacto(6, { contato: null }),
    );
    expect(
      valor(out, "depois7"),
      "o clique de OUTRA organização com o mesmo contact_id foi tocado: falta o filtro de organização",
    ).toBe(intacto(7));
  }

  it("os dois gatilhos estão instalados, ativos e no momento certo", () => {
    // `tgenabled` é do tipo "char": sem o `::text`, `text || "char"` é ambíguo (42725)
    const out = sql(`select t.tgname || '=' || t.tgenabled::text || ':' || pg_get_triggerdef(t.oid)
        from pg_trigger t
       where t.tgrelid = 'public.contacts'::regclass and not t.tgisinternal
         and t.tgname in ('trg_contacts_anonimizado_limpa_identidade_do_clique',
                          'trg_contacts_excluido_limpa_identidade_do_clique')
       order by t.tgname;`);
    expect(out, "falta um dos dois gatilhos, ou está desligado").toContain(
      "trg_contacts_anonimizado_limpa_identidade_do_clique=O:",
    );
    expect(out).toContain("trg_contacts_excluido_limpa_identidade_do_clique=O:");
    expect(out).toMatch(/AFTER UPDATE OF is_anonymized ON public\.contacts FOR EACH ROW WHEN/);
    // ANTES do delete: depois dele a FK já soltou o vínculo e o clique não sabe de quem é
    expect(out).toMatch(/BEFORE DELETE ON public\.contacts FOR EACH ROW EXECUTE FUNCTION/);
  });

  it("a função dos gatilhos é security definer, com search_path vazio, e fechada para quem não é servidor", () => {
    const out =
      sql(`select p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ','), '')
        from pg_proc p where p.oid = 'public.fn_lgpd_limpar_identidade_do_clique()'::regprocedure;`);
    expect(out, "definer + search_path vazio").toMatch(/^true\|search_path=(""|'')?$/);
  });

  /**
   * Cada porta por onde o contato vira `is_anonymized`. O `linhas` mede o que a
   * virada alcançou (1 = tocou a ficha, 0 = a RLS filtrou e o teste estaria
   * vazio); nas portas por função, é 1 quando o retorno diz `already_anonymized =
   * false`, e a contagem da ficha anonimizada confere em seguida.
   */
  const PORTAS: ReadonlyArray<{ nome: string; virar: string }> = [
    {
      nome: "UPDATE direto, como superusuário (o helper sql)",
      virar: `with u as (${ANONIMIZAR_CONTATO} returning 1) select 'linhas=' || count(*) from u;`,
    },
    {
      nome: "UPDATE direto, sob service_role",
      virar: comoServico(
        `with u as (${ANONIMIZAR_CONTATO} returning 1) select 'linhas=' || count(*) from u;`,
      ),
    },
    {
      nome: "RPC do pedido formal (fn_lgpd_cascade_redact_contact), sob service_role",
      virar: comoServico(
        `select 'linhas=' || case (public.fn_lgpd_cascade_redact_contact('${GOV_ORG}', '${CONTATO}', null) ->> 'already_anonymized')
           when 'false' then 1 else 0 end;`,
      ),
    },
    {
      nome: "RPC do botão da ficha (fn_lgpd_anonymize_contact), sob authenticated (admin, aal2)",
      virar: comoMembro(
        GOV_ADMIN,
        `select 'linhas=' || case (public.fn_lgpd_anonymize_contact('${GOV_ORG}', '${CONTATO}') ->> 'already_anonymized')
           when 'false' then 1 else 0 end;`,
      ),
    },
  ];

  it.each(PORTAS)("$nome: limpa IP, navegador, fbc e fbp do titular e só dele", ({ virar }) => {
    const out = sql(`begin; ${cenario}
      ${retratos("antes")}
      ${virar}
      select 'anonimizado=' || count(*) from public.contacts where id = '${CONTATO}' and is_anonymized;
      ${retratos("depois")}
      rollback;`);
    conferirAntes(out);
    // a flag virou de verdade, por UMA linha: sem isto o teste seria vazio
    expect(valor(out, "linhas")).toBe("1");
    expect(valor(out, "anonimizado")).toBe("1");
    conferirDepois(out);
  });

  it("sob authenticated o UPDATE direto da flag é recusado pelo servidor — por isso a porta do botão é a RPC", () => {
    const erro = erroDe(`begin; ${cenario}
      ${comoMembro(GOV_ADMIN, `${ANONIMIZAR_CONTATO};`)}
      rollback;`);
    // a RLS deixou a linha passar (as claims valem) e o guarda do servidor a barrou: não é um 0 linhas mudo
    expect(erro, "o UPDATE direto da flag como authenticated passou").not.toBeNull();
    expect(erro).toContain("contacts_fusao_e_anonimizacao_so_pelo_servidor");
  });

  it("editar o contato, ou repetir a flag que já virou, não toca na identidade do clique", () => {
    const out = sql(`begin; ${cenario}
      update public.contacts set display_name = 'Outro nome sintetico' where id = '${CONTATO}';
      ${retratos("editado")}
      ${ANONIMIZAR_CONTATO};
      ${inserir({ n: 8, idade: "1 day" })}
      ${ANONIMIZAR_CONTATO};
      ${retrato("repetido8", 8)}
      rollback;`);
    for (const [n, estado] of ANTES) {
      expect(valor(out, `editado${n}`), `o clique ${n} mudou sem o contato ser anonimizado`).toBe(
        intacto(n, estado),
      );
    }
    // o gatilho é da TRANSIÇÃO false → true: um clique gravado depois da virada não sai por ele. Sai pela
    // próxima chamada do expurgo, que redige sem olhar a idade o clique de contato anonimizado (bloco
    // "expurgo e contato anonimizado"), ou pelo backfill a cada atualização
    expect(valor(out, "repetido8")).toBe(intacto(8));
  });

  it("query_raw escalar no clique do titular não derruba a anonimização: o IP sai e o escalar fica", () => {
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "2 days", navegador: null, queryRaw: ESCALAR })}
      ${inserir({ n: 2, idade: "2 days", ip: null, navegador: null, queryRaw: ESCALAR })}
      ${inserir({ n: 3, idade: "2 days" })}
      ${ANONIMIZAR_CONTATO};
      ${bruto("depois1", 1)}
      ${bruto("depois2", 2)}
      ${retrato("depois3", 3)}
      rollback;`);
    expect(valor(out, "depois1")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois2")).toBe(`${NULO}|"fbc"`);
    // o escalar não abortou a linha do lado: o clique normal do mesmo contato também saiu
    expect(valor(out, "depois3")).toBe(redigido(3));
  });
});

describe("exclusão do contato: a identidade sai ANTES de a FK soltar o vínculo", () => {
  const titularEVizinhos = `${titular}
    insert into public.contacts(id, organization_id, display_name)
      values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
    ${outraOrganizacao}
    ${inserir({ n: 1, idade: "2 days" })}
    ${inserir({ n: 2, idade: "1 day", ip: IPV6, casado: false })}
    ${inserir({ n: 3, idade: "10 days", ip: null, cookies: false })}
    ${inserir({ n: 4, idade: "2 days", contato: VIZINHO })}
    ${inserir({ n: 5, idade: "2 days", org: OUTRA_ORG, contato: CONTATO_DA_OUTRA_ORG })}
    ${inserir({ n: 6, idade: "2 days", contato: null })}
    ${inserir({ n: 7, idade: "2 days", org: OUTRA_ORG })}`;
  const retratos = (momento: string) =>
    [1, 2, 3, 4, 5, 6, 7].map((n) => retrato(`${momento}${n}`, n)).join("\n");
  const EXCLUIR = `select 'apagou=' || public.fn_apagar_contato_com_historico('${CONTATO}', '${GOV_ORG}');`;

  /**
   * Depois da exclusão a FK (`on delete set null`) soltou o `contact_id` de TODO
   * clique que apontava para a ficha, inclusive o de outra organização — a FK não
   * conhece organização. O que separa os dois é a IDENTIDADE: a do titular sai, a
   * do clique de outra organização fica.
   */
  function conferirDepois(out: string): void {
    expect(valor(out, "apagou")).toBe("true");
    expect(valor(out, "ficha"), "o gatilho de exclusão devolveu null e CANCELOU o delete").toBe(
      "0",
    );
    expect(valor(out, "depois1")).toBe(redigido(1, { contato: null }));
    expect(valor(out, "depois2")).toBe(redigido(2, { casado: false, contato: null }));
    expect(valor(out, "depois3")).toBe(redigido(3, { contato: null }));
    expect(valor(out, "depois4"), "o clique do vizinho foi tocado").toBe(
      intacto(4, { contato: VIZINHO }),
    );
    expect(valor(out, "depois5"), "o clique do contato de outra organização foi tocado").toBe(
      intacto(5, { contato: CONTATO_DA_OUTRA_ORG }),
    );
    expect(valor(out, "depois6"), "o clique sem dono foi tocado").toBe(
      intacto(6, { contato: null }),
    );
    expect(
      valor(out, "depois7"),
      "o clique de OUTRA organização com o mesmo contact_id foi tocado: falta o filtro de organização",
    ).toBe(intacto(7, { contato: null }));
  }

  it("excluir sob authenticated (agente da organização): a exclusão não dá 42501 e o clique fica sem identidade", () => {
    const out = sql(`begin; ${titularEVizinhos}
      ${retratos("antes")}
      ${comoMembro(GOV_AGENT_A, EXCLUIR)}
      select 'ficha=' || count(*) from public.contacts where id = '${CONTATO}';
      ${retratos("depois")}
      rollback;`);
    // o clique do titular existia, com a identidade, antes da exclusão
    expect(valor(out, "antes1")).toBe(intacto(1));
    expect(valor(out, "antes2")).toBe(intacto(2, { ip: IPV6, casado: false }));
    conferirDepois(out);
  });

  it("excluir sob service_role: mesma coisa", () => {
    const out = sql(`begin; ${titularEVizinhos}
      ${retratos("antes")}
      ${comoServico(EXCLUIR)}
      select 'ficha=' || count(*) from public.contacts where id = '${CONTATO}';
      ${retratos("depois")}
      rollback;`);
    expect(valor(out, "antes1")).toBe(intacto(1));
    conferirDepois(out);
  });

  it("a função dos gatilhos é a mesma da anonimização e devolve a linha antiga: o delete segue", () => {
    const corpo = sql(`select prosrc from pg_proc
       where oid = 'public.fn_lgpd_limpar_identidade_do_clique()'::regprocedure;`);
    expect(corpo).toMatch(/if tg_op = 'DELETE' then\s+return old;/i);
  });

  it("a soltura da reserva por horário (contact_id = null) NÃO limpa nada", () => {
    // é o que `lib/leads/origem-por-horario.ts` faz quando a origem não foi gravada: o clique
    // volta a ser órfão legítimo e a identidade dele fica, porque o gatilho é de contacts
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "2 days", casado: false })}
      ${retrato("antes", 1)}
      update public.meta_ads_click_refs set contact_id = null
       where organization_id = '${GOV_ORG}' and id = '${CLIQUE(1)}'
         and contact_id = '${CONTATO}' and matched_at is null;
      ${retrato("depois", 1)}
      rollback;`);
    expect(valor(out, "antes")).toBe(intacto(1, { casado: false }));
    expect(valor(out, "depois")).toBe(intacto(1, { casado: false, contato: null }));
  });

  it("query_raw escalar no clique do titular não impede a exclusão: o IP sai e o escalar fica", () => {
    const out = sql(`begin; ${titular}
      ${inserir({ n: 1, idade: "2 days", navegador: null, queryRaw: ESCALAR })}
      ${inserir({ n: 2, idade: "2 days", ip: null, navegador: null, queryRaw: ESCALAR })}
      ${inserir({ n: 3, idade: "2 days" })}
      ${comoMembro(GOV_AGENT_A, EXCLUIR)}
      select 'ficha=' || count(*) from public.contacts where id = '${CONTATO}';
      ${bruto("depois1", 1)}
      ${bruto("depois2", 2)}
      ${retrato("depois3", 3)}
      rollback;`);
    expect(valor(out, "apagou")).toBe("true");
    expect(valor(out, "ficha")).toBe("0");
    expect(valor(out, "depois1")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois2")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois3")).toBe(redigido(3, { contato: null }));
  });
});

describe("o resíduo: reaplicar o apêndice cura o clique que pertence a contato já anonimizado", () => {
  /** O backfill é o último comando da migration: o único `update ... r` depois das funções. */
  function backfillDaMigration(): string {
    const texto = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
    const inicio = texto.lastIndexOf("update public.meta_ads_click_refs r");
    expect(inicio, "o backfill não está mais no fim da migration").toBeGreaterThan(-1);
    const comando = texto.slice(inicio);
    expect(comando).toContain("from public.contacts c");
    return comando;
  }

  /** O titular JÁ anonimizado, e o clique gravado para a ficha DEPOIS da virada. */
  const residuo = `${titular}
    insert into public.contacts(id, organization_id, display_name)
      values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
    ${ANONIMIZAR_CONTATO};
    ${inserir({ n: 1, idade: "1 day" })}
    ${inserir({ n: 2, idade: "1 day", navegador: null, queryRaw: ESCALAR })}
    ${inserir({ n: 3, idade: "1 day", ip: null, navegador: null, queryRaw: ESCALAR })}
    ${inserir({ n: 4, idade: "1 day", contato: VIZINHO })}
    ${inserir({ n: 5, idade: "1 day", contato: null })}`;

  it("limpa o resíduo, deixa o escalar e o vizinho como estão, e repetir não muda nada", () => {
    const backfill = backfillDaMigration();
    const out = sql(`begin; ${residuo}
      ${retrato("antes1", 1)}
      ${bruto("antes2", 2)}
      ${bruto("antes3", 3)}
      ${backfill}
      ${retrato("depois1", 1)}
      ${bruto("depois2", 2)}
      ${bruto("depois3", 3)}
      ${retrato("depois4", 4)}
      ${retrato("depois5", 5)}
      ${backfill}
      ${retrato("repetido1", 1)}
      rollback;`);
    // o gatilho NÃO limpou: a virada tinha acontecido antes de o clique existir
    expect(valor(out, "antes1")).toBe(intacto(1));
    expect(valor(out, "antes2")).toBe(`${IPV4}|"fbc"`);
    expect(valor(out, "antes3")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois1")).toBe(redigido(1));
    expect(valor(out, "depois2")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois3")).toBe(`${NULO}|"fbc"`);
    expect(valor(out, "depois4"), "o clique de contato NÃO anonimizado foi tocado").toBe(
      intacto(4, { contato: VIZINHO }),
    );
    expect(valor(out, "depois5"), "o clique sem dono foi tocado").toBe(
      intacto(5, { contato: null }),
    );
    expect(valor(out, "repetido1")).toBe(redigido(1));
  });

  it("não cruza organizações: o clique de outra organização com o mesmo contact_id fica", () => {
    const backfill = backfillDaMigration();
    const out = sql(`begin; ${residuo} ${outraOrganizacao}
      ${inserir({ n: 6, idade: "1 day", org: OUTRA_ORG })}
      ${backfill}
      ${retrato("depois6", 6)}
      rollback;`);
    expect(valor(out, "depois6")).toBe(intacto(6));
  });
});

describe("quem pode chamar: só o servidor", () => {
  const FUNCOES = [
    "public.fn_expurgar_identidade_do_clique_vencida(int,int)",
    "public.fn_lgpd_limpar_identidade_do_clique()",
  ];

  it.each(FUNCOES)(
    "%s: anon e authenticated não executam, por nenhuma das duas origens",
    (funcao) => {
      const out = sql(`select 'anon=' || has_function_privilege('anon', '${funcao}', 'execute')
        || ',authenticated=' || has_function_privilege('authenticated', '${funcao}', 'execute');`);
      expect(out).toBe("anon=false,authenticated=false");
    },
  );

  function erroSob(papel: string): string | null {
    return erroDe(`begin; set local role ${papel}; select ${EXPURGAR}(); rollback;`);
  }

  it("o service_role chama o expurgo — controle positivo da sonda", () => {
    expect(erroSob("service_role")).toBeNull();
  });

  it.each(["anon", "authenticated"])("%s é barrado ao chamar o expurgo", (papel) => {
    const erro = erroSob(papel);
    expect(erro, `\`${papel}\` chamou o expurgo SEM erro`).not.toBeNull();
    expect(erro).toContain("permission denied");
  });

  it("o expurgo é security definer com search_path fixo: sem ele o definer resolveria nomes pelo caminho de quem chama", () => {
    const out =
      sql(`select p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ','), '')
        from pg_proc p where p.oid = 'public.fn_expurgar_identidade_do_clique_vencida(int,int)'::regprocedure;`);
    expect(out).toMatch(/^true\|search_path=public, pg_temp$/);
  });
});

describe("quem pode chamar: o TEXTO que o self-host aplica também fecha as duas funções", () => {
  /**
   * O bloco de cima mede o BANCO que o baseline inteiro produz, e a varredura global do
   * fim do baseline revoga de `anon` o que qualquer migration esqueceu: tirar o revoke de
   * `anon` do texto não muda nada lá. Mas a migration aplicada SOZINHA (Supabase CLI) não
   * passa por essa varredura e ficaria com a função aberta, sem que teste nenhum visse.
   * Por isso o texto da migration e o do apêndice são conferidos em separado, e cada um
   * tem de trazer o próprio fechamento.
   */
  function executavel(texto: string): string {
    return texto
      .replace(/--[^\n]*/g, "")
      .replace(/\s+/g, " ")
      .replace(/\s*([(),;])\s*/g, "$1");
  }
  /** O comando está no texto, para essa função e esse papel? Os dois lados passam pelo mesmo normalizador. */
  function tem(
    texto: string,
    comando: "revoke all" | "revoke execute" | "grant execute",
    funcao: string,
    papel: string,
  ): boolean {
    const preposicao = comando === "grant execute" ? "to" : "from";
    return executavel(texto).includes(
      executavel(`${comando} on function ${funcao} ${preposicao} ${papel};`),
    );
  }

  it("CONTROLE: o comparador distingue papel e privilégio — o revoke de um papel não vale pelo de outro", () => {
    const so = "revoke execute   on function public.f(int,\n int)  from authenticated;";
    expect(tem(so, "revoke execute", "public.f(int,int)", "authenticated")).toBe(true);
    expect(tem(so, "revoke execute", "public.f(int,int)", "anon")).toBe(false);
    expect(tem(so, "revoke all", "public.f(int,int)", "authenticated")).toBe(false);
    expect(tem(so, "revoke execute", "public.g(int,int)", "authenticated")).toBe(false);
  });

  const FONTES: Array<[string, () => string]> = [
    ["a migration", () => readFileSync(MIGRATION, "utf8")],
    ["o apêndice do baseline", apendiceDoBaseline],
  ];
  const FUNCOES_FECHADAS = [
    { funcao: "public.fn_expurgar_identidade_do_clique_vencida(int,int)", servidor: true },
    { funcao: "public.fn_lgpd_limpar_identidade_do_clique()", servidor: false },
  ] as const;

  describe.each(FONTES)("%s", (_nome, texto) => {
    it.each(FUNCOES_FECHADAS)(
      "fecha $funcao para public, anon e authenticated",
      ({ funcao, servidor }) => {
        const t = texto();
        expect(tem(t, "revoke all", funcao, "public"), "falta `revoke all ... from public`").toBe(
          true,
        );
        expect(
          tem(t, "revoke execute", funcao, "anon"),
          "falta `revoke execute ... from anon`: a função ficaria aberta à origem de anon",
        ).toBe(true);
        expect(
          tem(t, "revoke execute", funcao, "authenticated"),
          "falta `revoke execute ... from authenticated`",
        ).toBe(true);
        // só o expurgo tem chamador (o cron, como service_role); a função do gatilho não tem
        if (servidor) {
          expect(
            tem(t, "grant execute", funcao, "service_role"),
            "falta `grant execute ... to service_role`: o cron não consegue chamar o expurgo",
          ).toBe(true);
        }
      },
    );

    it("nenhum grant abre função para public, anon ou authenticated", () => {
      expect(executavel(texto())).not.toMatch(
        /\bgrant\b[^;]*\bto\s+(public|anon|authenticated)\b/i,
      );
    });
  });
});

describe("duas sessões: depois de esperar o lock, o expurgo só redige e conta o que ainda se qualifica", () => {
  /**
   * O lote é escolhido antes do lock. Quem muda a linha nesse meio tempo faz o UPDATE do
   * expurgo ESPERAR e reavaliá-la, e o que ele não repetir no próprio WHERE continua valendo
   * pelo que a linha era. São dois estragos, um caso para cada:
   *
   *   - CONTAGEM (identidade): duas rodadas sobre o mesmo lote, como o cron sobreposto a uma
   *     chamada manual, somariam mais linhas do que existem. É o número que o cron registra e
   *     que o SLA da LGPD cita.
   *   - PERDA (motivo): a reserva de um contato anonimizado, promovida a um contato ativo,
   *     teria o clique recente DESTE apagado, sem volta.
   *
   * Duas sessões de verdade, e a SOBREPOSIÇÃO é provada, não suposta pelo relógio: a sessão que
   * trava só é solta depois de o banco mostrar a outra esperando por ela. Cada sessão é um
   * psql próprio (`docker exec`), com `application_name` para o `pg_stat_activity` achar quem
   * é quem.
   *
   * Na contagem valem os dois desenhos honestos: B esperar e acordar com 0, ou pular as linhas
   * travadas e terminar com 0. Na promoção a espera é exigida: sem ela a reavaliação depois do
   * lock não roda, e o verde não diria nada.
   *
   * Cliques e contatos ficam COMMITADOS (duas sessões não enxergam a transação uma da outra) e
   * são apagados no `finally`: o expurgo age na tabela inteira, e o que sobrasse mudaria a
   * contagem de qualquer teste depois, por isso este bloco é o último do arquivo.
   */
  const CONTAINER = process.env.TEST_DB_CONTAINER as string;
  const SEIS = [1, 2, 3, 4, 5, 6];
  const IDS = SEIS.map((n) => `'${CLIQUE(n)}'`).join(", ");

  interface Sessao {
    /** Escreve na entrada da sessão sem encerrá-la. */
    escrever(trecho: string): void;
    /** Resolve quando a linha `marcador` (um `\echo`) aparece na saída. */
    aguardar(marcador: string): Promise<void>;
    /** Fecha a entrada e resolve com a saída inteira quando o psql termina; rejeita se ele sair com erro. */
    encerrar(): Promise<string>;
    terminou(): boolean;
  }

  function abrirSessao(aplicacao: string): Sessao {
    const p = spawn(
      "docker",
      [
        "exec",
        "-i",
        "-e",
        `PGAPPNAME=${aplicacao}`,
        CONTAINER,
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-qtA",
        "-f",
        "-",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let saida = "";
    let erro = "";
    let fim = false;
    const acordar: Array<() => void> = [];
    p.stdout.on("data", (d: Buffer) => {
      saida += d.toString();
      for (const a of [...acordar]) a();
    });
    p.stderr.on("data", (d: Buffer) => {
      erro += d.toString();
    });
    // escrever numa sessão que já saiu dá EPIPE; o motivo aparece em `encerrar()`, com o stderr do psql
    p.stdin.on("error", () => undefined);
    const terminado = new Promise<string>((resolve, reject) => {
      p.on("close", (codigo) => {
        fim = true;
        for (const a of [...acordar]) a();
        if (codigo === 0) resolve(saida);
        else reject(new Error(`o psql de ${aplicacao} saiu com ${String(codigo)}: ${erro}`));
      });
    });
    // a rejeição chega a quem chamar `encerrar()`; sem isto, um psql que morre antes viraria erro solto
    terminado.catch(() => undefined);
    return {
      escrever: (trecho) => {
        p.stdin.write(trecho);
      },
      aguardar: (marcador) =>
        new Promise<void>((resolve, reject) => {
          const limite = setTimeout(
            () => reject(new Error(`${aplicacao} não imprimiu ${marcador} em 30 s: ${erro}`)),
            30_000,
          );
          const verificar = (): boolean => {
            if (saida.split("\n").includes(marcador)) resolve();
            else if (fim)
              reject(new Error(`${aplicacao} terminou sem imprimir ${marcador}: ${erro}`));
            else return false;
            clearTimeout(limite);
            return true;
          };
          if (verificar()) return;
          const ouvinte = (): void => {
            if (verificar()) acordar.splice(acordar.indexOf(ouvinte), 1);
          };
          acordar.push(ouvinte);
        }),
      encerrar: () => {
        p.stdin.end();
        return terminado;
      },
      terminou: () => fim,
    };
  }

  const dormir = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Dá até 30 s para `sessao` (de nome `espera`) parar num lock que a sessão `trava` segura.
   * `false` se ela terminou sem esperar, ou se o prazo acabou.
   */
  async function esperouNoLock(sessao: Sessao, espera: string, trava: string): Promise<boolean> {
    const bloqueada = `select count(*) from pg_stat_activity b
      join pg_stat_activity a on a.pid = any (pg_blocking_pids(b.pid))
     where b.application_name = '${espera}' and a.application_name = '${trava}';`;
    const inicio = Date.now();
    while (!sessao.terminou() && Date.now() - inicio < 30_000) {
      if (sql(bloqueada) === "1") return true;
      await dormir(100);
    }
    return false;
  }

  it("A trava as seis linhas, B espera, A redige as seis e confirma: A conta 6, B conta 0, a soma é o que existe", async () => {
    sql(SEIS.map((n) => inserir({ n, idade: "91 days", contato: null })).join("\n"));
    const sessoes: Sessao[] = [];
    try {
      const a = abrirSessao("expurgo_a");
      sessoes.push(a);
      a.escrever(`begin;
        select 'travadas=' || count(*) from (
          select id from public.meta_ads_click_refs where id in (${IDS}) order by id for update) t;
        \\echo A_TRAVOU\n`);
      await a.aguardar("A_TRAVOU");

      // com as seis linhas travadas por A, B escolhe o MESMO lote e vai para o UPDATE
      const b = abrirSessao("expurgo_b");
      sessoes.push(b);
      b.escrever(`begin;
        set local role service_role;
        select 'b=' || ${EXPURGAR}();
        commit;\n`);
      const saidaB = b.encerrar();

      // só solta A depois de ver B esperando por ela, ou B já terminada (o desenho que pula as travadas)
      const esperou = await esperouNoLock(b, "expurgo_b", "expurgo_a");
      expect(
        esperou || b.terminou(),
        "B nem esperou por A nem terminou em 30 s: a sobreposição não foi provada, e o resultado abaixo seria vazio",
      ).toBe(true);

      a.escrever(`select 'a=' || ${EXPURGAR}();\ncommit;\n`);
      const saidaA = await a.encerrar();
      const saidaDeB = await saidaB;

      expect(valor(saidaA, "travadas"), "A não travou as seis linhas").toBe("6");
      expect(valor(saidaA, "a"), "A redigiu menos de seis").toBe("6");
      expect(
        valor(saidaDeB, "b"),
        "B contou linhas que A já tinha limpado: o UPDATE do expurgo não revalida o predicado de identidade",
      ).toBe("0");
      // o que existe no banco: as seis linhas continuam lá (redige, não apaga) e nenhuma tem identidade
      const restam =
        sql(`select 'linhas=' || count(*) from public.meta_ads_click_refs where id in (${IDS});
        select 'com_identidade=' || count(*) from public.meta_ads_click_refs
          where id in (${IDS}) and (client_ip_address is not null or client_user_agent is not null
            or query_raw ?| array['fbc','fbp']);`);
      expect(valor(restam, "linhas")).toBe("6");
      expect(valor(restam, "com_identidade")).toBe("0");
    } finally {
      // sem commit, o EOF faz o psql sair e o servidor desfaz a transação, o que solta quem espera;
      // com commit já dado, é só fechar uma entrada que já fechou
      await Promise.allSettled(sessoes.map((s) => s.encerrar()));
      sql(`delete from public.meta_ads_click_refs where id in (${IDS});`);
    }
  }, 60_000);

  it("a reserva do anonimizado vira clique de contato ativo durante a espera: 0 redigidas, e o IP e o navegador ficam", async () => {
    const sessoes: Sessao[] = [];
    try {
      sql(`${titular}
        insert into public.contacts(id, organization_id, display_name)
          values ('${VIZINHO}', '${GOV_ORG}', 'Vizinho sintetico');
        ${ANONIMIZAR_CONTATO};
        ${inserir({ n: 1, idade: "1 day", casado: false })}`);
      // controle positivo: antes da promoção, a reserva está no lote do expurgo
      const controle = sql(`begin; select 'controle=' || ${EXPURGAR}(); rollback;`);
      expect(valor(controle, "controle")).toBe("1");

      // a promoção é o UPDATE do `casarClickRef` (troca o dono e casa de uma vez), e segura o lock
      const promocao = abrirSessao("promocao_da_reserva");
      sessoes.push(promocao);
      promocao.escrever(`begin;
        set local role service_role;
        with p as (
          update public.meta_ads_click_refs set contact_id = '${VIZINHO}', matched_at = now()
           where organization_id = '${GOV_ORG}' and token = 'tok-1' and matched_at is null
          returning 1)
        select 'promovidas=' || count(*) from p;
        \\echo PROMOVIDA\n`);
      await promocao.aguardar("PROMOVIDA");

      // o expurgo escolhe o lote pela linha antiga (reservada para o anonimizado) e para no lock
      const expurgo = abrirSessao("expurgo_da_promocao");
      sessoes.push(expurgo);
      expurgo.escrever(`begin;
        set local role service_role;
        select 'redigidas=' || ${EXPURGAR}();
        commit;\n`);
      const saidaDoExpurgo = expurgo.encerrar();
      expect(
        await esperouNoLock(expurgo, "expurgo_da_promocao", "promocao_da_reserva"),
        "o expurgo não esperou a promoção: a reavaliação depois do lock não foi exercida",
      ).toBe(true);

      promocao.escrever("commit;\n");
      expect(valor(await promocao.encerrar(), "promovidas"), "a promoção não pegou a reserva").toBe(
        "1",
      );
      expect(
        valor(await saidaDoExpurgo, "redigidas"),
        "o expurgo redigiu o clique que passou a ser de um contato ativo: o UPDATE não revalida o motivo",
      ).toBe("0");
      expect(valor(sql(retrato("depois", 1)), "depois")).toBe(intacto(1, { contato: VIZINHO }));
    } finally {
      await Promise.allSettled(sessoes.map((s) => s.encerrar()));
      sql(`delete from public.meta_ads_click_refs where id = '${CLIQUE(1)}';
        delete from public.contacts where id in ('${CONTATO}', '${VIZINHO}');`);
    }
  }, 60_000);
});
