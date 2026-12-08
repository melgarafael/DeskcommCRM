import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { relativoEmBarraNormal } from "./helpers/caminho";

/**
 * A CERCA DAS ROTAS DE LISTA — toda leitura de coleção em tabela de inquilino
 * diz de QUAL organização está falando.
 *
 * ─── O que ela prende ───────────────────────────────────────────────────────
 * A #4845 (2026-12-07) mediu o defeito em produção: as telas de Comandas e de
 * Faturamento mostravam e gravavam dados da OUTRA empresa. A RLS não faltava —
 * `fn_user_org_ids()` devolve TODAS as organizações de que a pessoa é membro,
 * então quem administra duas vê as duas misturadas. Faltava o ESCOPO:
 *
 *   RLS       = PISO   — impede o inquilino A de ver o B.
 *   `.eq("organization_id", …)` = ESCOPO — escolhe QUAL das organizações DELE
 *                esta resposta está mostrando agora.
 *
 * As instâncias foram consertadas (`financeiro/comandas{,/pendentes,/faturar-lote}`,
 * `financeiro/lancamentos`, `honorarios/contratos`) e provadas em
 * `tests/helpers/postgrest-de-duas-empresas.ts`. O que não existia era a CERCA:
 * a próxima rota de listagem escrita sem o filtro passaria verde, e o defeito
 * voltaria pela porta de quem não leu a issue. Este arquivo é essa cerca.
 *
 * ─── O que ela NÃO prova (e é honesto dizer) ────────────────────────────────
 * • Ela lê a FORMA, não o VALOR. `.eq("organization_id", org)` com `org` vindo
 *   da organização errada passa aqui: decidir de onde veio a variável é
 *   indizível por leitura estática. Dois casos vizinhos, que são erro por si,
 *   ESTÃO cobertos (organização literal no código e organização vinda do
 *   pedido — ver `valoresSuspeitos`). Quem prova o valor é o teste de duas
 *   empresas (`postgrest-de-duas-empresas.ts`), que APLICA os filtros e conta
 *   as linhas da vizinha. As duas provas são complementares: esta impede o
 *   ESQUECIMENTO, aquela impede o valor trocado.
 * • Ela não sabe se a RLS existe. Tabela sem RLS é assunto de
 *   `tests/invariants/rls-completude-varredura.test.ts`.
 * • `.from(<variável>)` (nome de tabela em constante) não é lido: todas as
 *   rotas do repo escrevem o nome literal, e um leitor de variável adivinharia.
 *
 * ─── Como o filtro é reconhecido (as formas legítimas) ──────────────────────
 * 1. NA CADEIA — `.eq|.in|.is|.match|.contains|.filter|.or("organization_id"…)`,
 *    inclusive aninhado em `.or(\`and(organization_id.eq.${org},…)\`)`.
 *    `.is("organization_id", null)` conta: é a linha de PLATAFORMA pedida de
 *    propósito, não um esquecimento.
 * 2. NO CONSTRUTOR, DEPOIS — `q = q.eq("organization_id", …)` numa linha
 *    seguinte. É a forma dos dossiês (`leads/[id]/timeline`,
 *    `contacts/[id]/timeline`, `pipelines/[id]/board`), onde o id vem primeiro
 *    e a organização entra logo abaixo, de propósito.
 * 3. POR HELPER DECLARADO — `.or(filtroDaPagina(org, …))`. Cada helper entra em
 *    `HELPERS_QUE_ESCOPAM` com o arquivo onde o `organization_id` é escrito;
 *    declarar não é afrouxar, é apontar onde a régua mora.
 * 4. ISENÇÃO NOMEADA — `ISENCOES`, cada uma com motivo escrito e data. A lista
 *    só ENCOLHE: entrada que não casa mais nenhuma consulta reprova.
 *
 * ─── O que NÃO é coluna de inquilino ────────────────────────────────────────
 * `company_id` foi medido e NÃO entra: no `baseline.sql` ele é FK para
 * `public.companies` (a empresa/telefone da recepção do contato, `:82275`), não
 * a chave do inquilino. A chave de inquilino deste schema é `organization_id`,
 * única — não existe coluna `org_id` (medido: zero ocorrências).
 *
 * ─── Alcance (medido em 2026-12-07, `origin/main @ 25e1279766`) ─────────────
 *   rotas `route.ts` em `app/api/v1`: 642
 *   rotas com `GET`:                  376
 *   rotas varridas (fora cron/admin): 552
 *   leituras de coleção medidas:      331, em 178 rotas
 *   isenções:                          5
 *
 * O que se mede é a LEITURA, não o verbo: `faturar-lote/route.ts` — uma das
 * rotas que a #4845 consertou — é `POST` e lê lista de agendamentos para
 * faturar. Escopar só `GET` deixaria de fora metade da família que originou a
 * cerca.
 *
 * `app/api/v1/cron/**` e `app/api/v1/admin/**` ficam FORA por natureza, não por
 * conveniência: o cron varre instalações inteiras por definição (é o vigia que
 * encontra a organização parada) e o `admin` é a plataforma falando com todas —
 * exigir `organization_id` ali reprovaria a função que eles existem para fazer.
 * O número de rotas fora do alcance é conferido abaixo, para a isenção de
 * diretório não virar a isenção de tudo.
 */
const RAIZ = process.cwd();
const AREA_DAS_ROTAS = "app/api/v1";

/** Tabelas com `organization_id`, lidas do schema que o kit aplica. */
function tabelasDeInquilino(): Set<string> {
  const sql = fs.readFileSync(path.join(RAIZ, "supabase/baseline.sql"), "utf8");
  const out = new Set<string>();
  // O dump escreve `CREATE TABLE IF NOT EXISTS "public"."x" (`; o apêndice
  // idempotente escreve `create table if not exists public.x (`. As duas formas.
  const criacao =
    /create table\s+(?:if not exists\s+)?(?:"?public"?\.)?"?([a-z_]+)"?\s*\(([\s\S]*?)\n\);/gi;
  for (const m of sql.matchAll(criacao)) {
    if (/"?organization_id"?\s/.test(m[2] ?? "")) out.add(m[1] as string);
  }
  const alteracao =
    /alter table\s+(?:if exists\s+)?(?:"?public"?\.)?"?([a-z_]+)"?\s+add column if not exists\s+"?organization_id"?/gi;
  for (const m of sql.matchAll(alteracao)) out.add(m[1] as string);
  return out;
}

const TENANT = tabelasDeInquilino();

/**
 * Diretórios fora do alcance, cada um com o motivo — e o motivo é a FUNÇÃO da
 * rota, não o gosto de quem escreveu.
 */
const FORA_DO_ALCANCE: ReadonlyArray<{ prefixo: string; motivo: string }> = [
  {
    prefixo: `${AREA_DAS_ROTAS}/cron/`,
    motivo:
      "Vigias: percorrem TODAS as organizações por definição (encontrar a parada, a " +
      "travada, a que perdeu o canal). Escopar por uma organização os faria parar de " +
      "enxergar as outras — o contrário do que existem para fazer.",
  },
  {
    prefixo: `${AREA_DAS_ROTAS}/admin/`,
    motivo:
      "Plataforma: o `is_platform_admin` fala com a instalação inteira, e a tela é a " +
      "lista de organizações. O pedido não tem organização ativa para filtrar.",
  },
];

/** `.eq("organization_id", …)` e irmãos — o FILTRO, nunca a substring. */
/**
 * `.neq` fica de fora: "todas as organizações menos esta" é o oposto de escopar.
 */
const FILTRO_DE_ORG = /\.(?:eq|in|is|match|contains|filter|or)\(\s*[`"']organization_id/;

/**
 * Helpers que JÁ escrevem o `organization_id` na consulta que devolvem.
 *
 * Cada um é uma promessa: quem entrar aqui se compromete a montar o filtro com a
 * organização recebida. O valor é o arquivo:linha onde isso acontece — é o que
 * a próxima pessoa lê antes de confiar.
 */
const HELPERS_QUE_ESCOPAM: Record<string, string> = {
  filtroDaPagina:
    "lib/leads/timeline-query.ts:124 — `comOrganizacao(orgId, …)` põe `organization_id` " +
    "no `or` do dossiê (e o cursor usa o mesmo `comOrganizacao`)",
};

const PADRAO_DE_HELPER = new RegExp(`\\b(${Object.keys(HELPERS_QUE_ESCOPAM).join("|")})\\(`);

/**
 * Consultas de lista que a varredura aceita sem filtro de organização — cada
 * uma com motivo escrito e data. Esta lista só ENCOLHE.
 */
const ISENCOES: Record<string, { data: string; motivo: string }> = {
  "app/api/v1/webhooks/meta-lead-ads/[token]/route.ts:webhook_sources": {
    data: "2026-12-07",
    motivo:
      "Porta PÚBLICA da Meta: não há sessão nem organização ativa no pedido. O " +
      "inquilino é resolvido pela FONTE (`meta_page_id` → `webhook_sources`), e é a " +
      "fonte que carrega `organization_id`; filtrar por organização aqui exigiria " +
      "justamente o dado que ainda não se tem.",
  },
  "app/api/v1/agencia/clientes/route.ts:agencia_clientes": {
    data: "2026-12-07",
    motivo:
      "A coluna de dono desta tabela é a AGÊNCIA, não a organização do cliente: a " +
      'rota já escopa com `.eq("agencia_id", auth.org.orgId)`. Acrescentar ' +
      "`organization_id` aqui esconderia os clientes que a agência gerencia em outras " +
      "organizações — que é o produto.",
  },
  "app/api/v1/webhook-sources/[id]/events/route.ts:webhook_events_log": {
    data: "2026-12-07",
    motivo:
      "O histórico é lido por `webhook_path_token`, e o token sai de uma fonte que a " +
      'linha 32 confere com `.eq("organization_id", activeOrg.orgId)` antes; a ' +
      "consulta abaixo herda esse escopo pelo token, que é único por instalação.",
  },
  "app/api/v1/webhooks/waha/route.ts:channel_sessions": {
    data: "2026-12-07",
    motivo:
      "Porta do PROVEDOR (WAHA): o pedido chega sem sessão de usuário e o inquilino é " +
      "resolvido pela sessão do canal (`waha_session_name`), que é a chave única global " +
      "— a organização vem DA LINHA lida, não de um filtro. A rota ainda confere o " +
      "segredo cifrado da própria sessão antes de ingerir.",
  },
  "app/api/v1/webhooks/waha/[token]/route.ts:channel_sessions": {
    data: "2026-12-07",
    motivo:
      "Mesma porta do provedor, na variante por token: a sessão do canal é lida por " +
      "`webhook_path_token`, e a organização sai da linha — o token É a credencial do " +
      "inquilino, então não existe organização no pedido para filtrar.",
  },
};

interface Consulta {
  /** `arquivo:tabela` — a chave das isenções. */
  chave: string;
  /** `arquivo:linha` — o que a mensagem de falha mostra. */
  onde: string;
  tabela: string;
  temFiltro: boolean;
}

/**
 * Apaga comentários SEM mudar o número de linhas nem os deslocamentos: a linha
 * do relatório é a linha do arquivo, e um `;` dentro de comentário não pode
 * cortar a cadeia.
 *
 * Foi medido em `ai/turn-traces/route.ts`: o comentário "…isola igual; isto é a
 * segunda." cortava a cadeia antes do `.eq("organization_id", …)` da linha
 * seguinte, e a rota aparecia como infratora. Pior que o falso positivo seria o
 * contrário: comentário nenhum pode ESCONDER um filtro.
 */
function apagarComentarios(fonte: string): string {
  const semBloco = fonte.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return semBloco.replace(
    /(^|[^:])\/\/[^\n]*/gm,
    (m, antes: string) => antes + " ".repeat(m.length - antes.length),
  );
}

/**
 * O fim da cadeia do construtor: `;` no nível zero, ou a próxima linha que não
 * continua com `.` (nem abre `[`).
 *
 * O `;` sozinho não basta — e isto foi MEDIDO por sabotagem no gate irmão das
 * telas: duas consultas dentro de um `Promise.all([…])` só têm `;` depois das
 * duas, e remover o filtro de uma deixava o gate verde contando o da vizinha.
 * Falso verde em gate é pior que gate nenhum.
 */
function fimDaCadeia(fonte: string, inicio: number): number {
  let i = inicio;
  let profundidade = 0;
  let texto: string | null = null;
  while (i < fonte.length) {
    const c = fonte[i] as string;
    if (texto !== null) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === texto) texto = null;
    } else if (c === '"' || c === "'" || c === "`") {
      texto = c;
    } else if (c === "(" || c === "[" || c === "{") {
      profundidade += 1;
    } else if (c === ")" || c === "]" || c === "}") {
      profundidade -= 1;
      if (profundidade < 0) return i;
    } else if (profundidade === 0 && c === ";") {
      return i;
    } else if (profundidade === 0 && c === "\n") {
      let k = i + 1;
      while (k < fonte.length && /[\s]/.test(fonte[k] as string)) k += 1;
      const proximo = fonte[k];
      if (proximo === undefined || (proximo !== "." && proximo !== "[")) return i;
    }
    i += 1;
  }
  return fonte.length;
}

/** O construtor em que a cadeia foi guardada, se houver (`let q = supabase…`). */
function variavelDaCadeia(fonte: string, inicio: number): string | null {
  const trecho = fonte.slice(Math.max(0, inicio - 200), inicio);
  const declaracao = /(?:const|let|var)\s+(\w+)\s*=\s*[\w.$[\]]*\s*$/.exec(trecho);
  if (declaracao) return declaracao[1] as string;
  const atribuicao = /(?:^|[;{}\n])\s*(\w+)\s*=\s*[\w.$[\]]*\s*$/.exec(trecho);
  return atribuicao ? (atribuicao[1] as string) : null;
}

/**
 * O filtro aplicado DEPOIS da cadeia, no mesmo construtor:
 *
 *     let leadQuery = supabase.from("crm_leads").select("id").eq("id", leadId);
 *     if (organizationId) leadQuery = leadQuery.eq("organization_id", organizationId);
 *
 * É a forma dos dossiês — o id primeiro, a organização logo abaixo — e não é
 * desculpa: o `.eq` adiado entra na consulta antes do `await`, e é ele que a
 * rota do token (cliente admin, sem RLS) usa para não atravessar inquilino.
 *
 * O trecho lido é o COMANDO da atribuição, até o fim da cadeia — nunca uma
 * janela de caracteres. Uma janela fixa atravessava para a consulta seguinte:
 * `if (status) q = q.eq("status", status);` seguido de outra consulta com
 * filtro de organização contava o filtro da vizinha, e a rota passava verde.
 */
function filtroAdiado(fonte: string, variavel: string | null): boolean {
  if (!variavel) return false;
  const alvo = new RegExp(`\\b${variavel}\\s*=\\s*${variavel}\\s*\\.\\w+\\(`, "g");
  for (const m of fonte.matchAll(alvo)) {
    const inicio = m.index ?? 0;
    const trecho = fonte.slice(inicio, fimDaCadeia(fonte, inicio));
    if (FILTRO_DE_ORG.test(trecho) || PADRAO_DE_HELPER.test(trecho)) return true;
  }
  return false;
}

/**
 * O VALOR do filtro — a segunda camada, estreita de propósito.
 *
 * A cerca principal mede a FORMA: existe `.eq("organization_id", …)`? Esta mede
 * duas coisas que a forma não cobre e que são erro por si:
 *
 *  • valor LITERAL — organização escrita no código é a empresa de quem
 *    desenvolveu, não a de quem está usando; nenhuma rota do repo faz isso hoje
 *    (medido: zero);
 *  • valor vindo do PEDIDO — `searchParams`, `nextUrl`, `req.url`. Deixar o
 *    cliente escolher a organização do filtro é entregar o inquilino inteiro a
 *    quem trocar um parâmetro de URL, e é o passo seguinte de quem "conserta" o
 *    filtro errado (medido: zero ocorrências no repo hoje).
 *
 * O que continua INDIZÍVEL é a variável que carrega outra organização
 * (`.eq("organization_id", orgDaOutraEmpresa)`): lida do código, ela é
 * indistinguível da correta. Quem prova o valor é o teste de duas empresas
 * (`tests/helpers/postgrest-de-duas-empresas.ts`), que APLICA o filtro e conta
 * as linhas da vizinha.
 */
const FILTRO_COM_VALOR =
  /\.(?:eq|in|neq|match|contains|filter|or)\(\s*[`"']organization_id[`"']\s*,\s*([^)\n]*)/g;

const SINAL_DE_PEDIDO = /(?:searchParams|nextUrl|\.url\b|req\.url|request\.url|url\.search)/;

interface ValorSuspeito {
  onde: string;
  valor: string;
  motivo: string;
}

function valoresSuspeitos(): ValorSuspeito[] {
  const out: ValorSuspeito[] = [];
  for (const { rel, absoluto } of ROTAS_VARRIDAS) {
    const bruto = fs.readFileSync(absoluto, "utf8");
    const fonte = apagarComentarios(bruto);
    for (const m of fonte.matchAll(FILTRO_COM_VALOR)) {
      const valor = (m[1] ?? "").trim();
      if (valor === "") continue;
      const literal = /^["'`]/.test(valor);
      const doPedido = SINAL_DE_PEDIDO.test(valor);
      if (!literal && !doPedido) continue;
      out.push({
        onde: `${rel}:${bruto.slice(0, m.index ?? 0).split("\n").length}`,
        valor,
        motivo: literal
          ? "organização LITERAL no código — é a empresa de quem escreveu, não a de quem usa"
          : "organização vinda do PEDIDO — o cliente escolheria o inquilino",
      });
    }
  }
  return out;
}

function arquivosDeRota(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return arquivosDeRota(p);
    return e.isFile() && e.name === "route.ts" ? [p] : [];
  });
}

const ROTAS = arquivosDeRota(path.join(RAIZ, AREA_DAS_ROTAS)).map((p) => ({
  absoluto: p,
  rel: relativoEmBarraNormal(RAIZ, p),
}));

const ROTAS_FORA_DO_ALCANCE = ROTAS.filter((r) =>
  FORA_DO_ALCANCE.some((f) => r.rel.startsWith(f.prefixo)),
);

const ROTAS_VARRIDAS = ROTAS.filter(
  (r) => !FORA_DO_ALCANCE.some((f) => r.rel.startsWith(f.prefixo)),
);

/**
 * A varredura: uma consulta por `.from("<tabela de inquilino>")` que é LEITURA
 * (`select`) e pode devolver MAIS DE UMA linha.
 *
 * O verbo do handler não entra na conta (ver o cabeçalho: `faturar-lote` é
 * `POST` e lê lista).
 *
 * Ficam de fora, por definição de "listagem":
 *  • `insert/update/delete/upsert` — ali a organização é VALOR gravado
 *    (`organization_id: org`), conferido pelo schema, não filtro de leitura;
 *  • leituras de UMA linha (`.single()`/`.maybeSingle()` na cadeia), que são
 *    detalhe por chave, não lista — o dossiê de um negócio não é a lista dele.
 */
function varredura(): { consultas: Consulta[]; rotasComLeitura: Set<string> } {
  const consultas: Consulta[] = [];
  const rotasComLeitura = new Set<string>();

  for (const { rel, absoluto } of ROTAS_VARRIDAS) {
    const bruto = fs.readFileSync(absoluto, "utf8");
    const fonte = apagarComentarios(bruto);

    for (const m of fonte.matchAll(/\.from\(["']([a-z_]+)["']\)/g)) {
      const tabela = m[1] as string;
      if (!TENANT.has(tabela)) continue;
      const inicio = m.index ?? 0;
      const cadeia = fonte.slice(inicio, fimDaCadeia(fonte, inicio));
      const operacao = /\.(select|insert|update|delete|upsert)\s*\(/.exec(cadeia);
      if (!operacao || operacao[1] !== "select") continue;
      if (/\.(maybeSingle|single)\s*\(/.test(cadeia)) continue;

      const temFiltro =
        FILTRO_DE_ORG.test(cadeia) ||
        PADRAO_DE_HELPER.test(cadeia) ||
        filtroAdiado(fonte, variavelDaCadeia(fonte, inicio));

      rotasComLeitura.add(rel);
      consultas.push({
        chave: `${rel}:${tabela}`,
        onde: `${rel}:${bruto.slice(0, inicio).split("\n").length}`,
        tabela,
        temFiltro,
      });
    }
  }

  return { consultas, rotasComLeitura };
}

const { consultas: TODAS, rotasComLeitura: COM_LEITURA } = varredura();

const ROTAS_COM_GET = ROTAS.filter((r) =>
  /^export (?:async )?function GET|^export const GET/m.test(fs.readFileSync(r.absoluto, "utf8")),
).length;

describe("rotas de lista falam da organização que estão mostrando", () => {
  it("a varredura enxerga schema e rotas (senão ela mede o vazio)", () => {
    // Controle do instrumento. Sem isto, mudar a forma do dump, renomear a
    // pasta das rotas ou quebrar o extrator deixaria o gate verde por não medir
    // nada. Os números são os de 2026-12-07; as asserções são de ordem de
    // grandeza para não reprovar a cada rota nova.
    expect(TENANT.size).toBeGreaterThanOrEqual(200);
    expect(TENANT.has("sales")).toBe(true);
    expect(TENANT.has("crm_leads")).toBe(true);
    expect(TENANT.has("financial_entries")).toBe(true);
    expect(TENANT.has("calendar_appointments")).toBe(true);

    expect(ROTAS.length).toBeGreaterThanOrEqual(600);
    expect(ROTAS_COM_GET).toBeGreaterThanOrEqual(320);
    expect(ROTAS_VARRIDAS.length).toBeGreaterThanOrEqual(500);
    expect(TODAS.length).toBeGreaterThanOrEqual(300);
    expect(COM_LEITURA.size).toBeGreaterThanOrEqual(160);

    // A isenção de DIRETÓRIO não pode virar a isenção de tudo: cron e admin
    // existem e são minoria. Se algum dia forem a maioria, este arquivo está
    // medindo a parte errada do produto.
    expect(ROTAS_FORA_DO_ALCANCE.length).toBeGreaterThanOrEqual(50);
    expect(ROTAS_VARRIDAS.length).toBeGreaterThan(ROTAS_FORA_DO_ALCANCE.length);

    // E a cobertura exigida pela issue: mais da metade das rotas com GET (376
    // hoje) tem de ser medida. Cerca que cobre pouco é cerca que não existe.
    expect(
      ROTAS_VARRIDAS.length,
      `varridas=${ROTAS_VARRIDAS.length} de ${ROTAS_COM_GET} rotas com GET — a cerca ` +
        "cobre menos da metade do que deveria cobrir",
    ).toBeGreaterThanOrEqual(Math.ceil(ROTAS_COM_GET / 2));
  });

  it("as rotas que a #4845 consertou estão DENTRO da varredura", () => {
    // Sem esta lista, a varredura poderia estar medindo 302 rotas e nenhuma
    // delas a família que originou a cerca — o verde não significaria nada para
    // quem lê a issue. São as cinco porta de entrada do financeiro.
    for (const rota of [
      "app/api/v1/financeiro/comandas/route.ts",
      "app/api/v1/financeiro/comandas/pendentes/route.ts",
      "app/api/v1/financeiro/comandas/faturar-lote/route.ts",
      "app/api/v1/financeiro/lancamentos/route.ts",
      "app/api/v1/honorarios/contratos/route.ts",
    ]) {
      expect(COM_LEITURA.has(rota), `${rota} não foi medida pela varredura`).toBe(true);
    }
  });

  it("a sonda mede o FILTRO, não a coluna citada no select", () => {
    // A regressão que este controle prende: `.select("id, organization_id")` com
    // filtro nenhum. Nomear a coluna não escopa nada — foi o falso verde medido
    // no gate irmão das telas.
    const soNoSelect = '.from("contacts").select("id, organization_id").eq("id", id)';
    expect(FILTRO_DE_ORG.test(soNoSelect)).toBe(false);
    expect(FILTRO_DE_ORG.test(`${soNoSelect}.eq("organization_id", org)`)).toBe(true);

    // As quatro formas legítimas, uma por uma.
    expect(FILTRO_DE_ORG.test('.from("sales").select("*").eq("organization_id", org)')).toBe(true);
    expect(FILTRO_DE_ORG.test('.from("sales").select("*").in("organization_id", orgs)')).toBe(true);
    expect(
      FILTRO_DE_ORG.test('.from("skill_versions").select("*").is("organization_id", null)'),
    ).toBe(true);
    expect(FILTRO_DE_ORG.test('.from("sales").select("*").or("organization_id.eq." + org)')).toBe(
      true,
    );
    expect(FILTRO_DE_ORG.test('.from("sales").select("*").neq("organization_id", org)')).toBe(
      false,
    );
    expect(PADRAO_DE_HELPER.test(".or(filtroDaPagina(orgId, leadId, contactId))")).toBe(true);

    // E a forma ADIADA, no construtor — a dos dossiês.
    const adiada =
      'let leadQuery = supabase.from("crm_leads").select("id").eq("id", leadId);\n' +
      'if (organizationId) leadQuery = leadQuery.eq("organization_id", organizationId);';
    expect(filtroAdiado(adiada, "leadQuery")).toBe(true);
    expect(
      filtroAdiado('let leadQuery = supabase.from("crm_leads").select("id");', "leadQuery"),
    ).toBe(false);
    // O filtro de OUTRA consulta logo abaixo não conta para esta: o trecho
    // termina no fim do comando, não numa janela de caracteres.
    const vizinha =
      'let q = supabase.from("sales").select("*");\n' +
      'if (status) q = q.eq("status", status);\n' +
      'const { data: outras } = await supabase.from("contacts").select("id").eq("organization_id", org);';
    expect(filtroAdiado(vizinha, "q")).toBe(false);

    // `company_id` NÃO é a chave do inquilino (é a empresa/telefone da
    // recepção): aceitá-lo abriria a porta que a cerca fecha.
    expect(TENANT.has("contacts")).toBe(true);
    expect(FILTRO_DE_ORG.test('.from("contacts").select("*").eq("company_id", empresa)')).toBe(
      false,
    );
  });

  it("toda leitura de lista em tabela de inquilino filtra a organização", () => {
    const faltando = TODAS.filter((c) => !c.temFiltro && !(c.chave in ISENCOES)).map(
      (c) => `${c.onde} → ${c.tabela}`,
    );

    expect(
      faltando,
      "A RLS é PISO, não ESCOPO: `fn_user_org_ids()` devolve todas as organizações do " +
        "usuário, então quem é membro de duas vê as duas misturadas — foi assim que " +
        "Comandas e Faturamento mostraram dados da outra empresa (#4845). Aplique " +
        '`.eq("organization_id", <a organização ativa deste pedido>)` na consulta — ou, ' +
        "se o id vem primeiro, no construtor logo abaixo (`q = q.eq(…)), como nos " +
        "dossiês. Se a consulta REALMENTE não deve ser escopada, declare em ISENCOES " +
        "com o motivo escrito e a data.",
    ).toEqual([]);
  });

  it("o filtro não escreve a organização nem a aceita do pedido", () => {
    const suspeitos = valoresSuspeitos().map((v) => `${v.onde} → ${v.valor} (${v.motivo})`);
    expect(
      suspeitos,
      "O filtro de organização não pode ter valor LITERAL (é a empresa de quem " +
        "escreveu, não a de quem usa) nem vir do PEDIDO (`searchParams`/`nextUrl`/" +
        "`req.url`): aí quem escolhe o inquilino é o cliente. Use a organização " +
        "resolvida pelo portão de autenticação (`authz.organizationId`, " +
        "`activeOrg.orgId`, …).",
    ).toEqual([]);

    // Controle positivo das duas regras: sem ele, um detector quebrado passaria
    // verde nos dois mundos.
    expect(SINAL_DE_PEDIDO.test('url.searchParams.get("org")')).toBe(true);
    expect(SINAL_DE_PEDIDO.test("authz.organizationId")).toBe(false);
    expect(/^["'`]/.test('"00000000-0000-0000-0000-000000000000"')).toBe(true);
    expect(/^["'`]/.test("activeOrg.orgId")).toBe(false);
  });

  it("nenhuma isenção sobra depois de o código ser consertado", () => {
    // Impede que a lista vire depósito: entrada que já não casa nenhuma consulta
    // sem filtro não está justificando nada.
    const orfas = Object.keys(ISENCOES).filter(
      (k) => !TODAS.some((c) => c.chave === k && !c.temFiltro),
    );
    expect(orfas, "Isenção sem consulta correspondente — remova.").toEqual([]);
  });

  it("toda isenção é datada e diz o motivo", () => {
    for (const [chave, { data, motivo }] of Object.entries(ISENCOES)) {
      expect(data, `${chave}: isenção sem data (AAAA-MM-DD)`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(motivo.length, `${chave}: motivo curto demais para ser conferível`).toBeGreaterThan(
        80,
      );
    }
  });
});
