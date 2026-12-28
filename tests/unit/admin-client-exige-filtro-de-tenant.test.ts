import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  caminhoDaCadeia,
  caminhosDoClienteAdmin,
  ehReceptorAdmin,
  escopoDeTipos,
  nomesDoClienteAdmin,
  passosDaCadeia,
  raizDaCadeia,
} from "./helpers/cliente-admin";
import { RAIZ_DO_REPO, arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

/**
 * A OUTRA METADE DA RLS: O CLIENTE DE SERVIÇO ALCANÇANDO TABELA TENANT-AWARE.
 *
 * ## O defeito que fez este arquivo existir (issue #834)
 *
 * `tests/invariants/rls-isolation.test.ts` percorre uma lista de tabelas e prova
 * que a POLÍTICA de RLS as protege — ele mede o mundo como um papel restrito o
 * vê (`set_config('request.jwt.claims', …)`, o mesmo caminho de `auth.uid()` e
 * `fn_user_org_ids()` que as policies usam).
 *
 * O vazamento de 14/set não passava por ali. `createAdminClient()` usa a
 * **service role**, que **contorna a RLS por desenho**, e as duas tabelas do
 * episódio (`conversations` e `messages`) estavam na lista do invariante: ele
 * seguia verde enquanto o handler alcançava a conversa de OUTRA organização.
 * Medido contra Postgres real, um chamador com contexto da org A inseriu
 * mensagem na conversa da org B.
 *
 * A doutrina já dizia o certo (CLAUDE.md, anti-pattern 10: "service role usado
 * em request handler sem filtrar `organization_id` manualmente") — e regra sem
 * mecanismo é intenção. É a mesma lição das definer expostas a `anon`: o gate
 * que existia media a outra metade.
 *
 * ## As três regras
 *
 *   - **R1 — escrita que CRIA linha** (`insert`/`upsert`) em tabela com
 *     `organization_id` precisa carregar o tenant: no payload, no `onConflict`
 *     ou no filtro. Sem isso a linha nova não tem dono declarado por quem
 *     escreveu — e foi exatamente esta a forma do episódio (mensagem inserida
 *     na conversa de outra organização).
 *   - **R2 — nenhuma cadeia sem filtro ALGUM**: `select`/`update`/`delete` que
 *     não filtra coluna nenhuma varre (ou reescreve) a tabela inteira, de todos
 *     os tenants. Vale para leitura e para mutação.
 *   - **R3 — toda cadeia que filtra por CHAVE carrega o tenant**: a R2 aceita
 *     qualquer filtro como escopo, então `admin.from("x").update(…).eq("id", id)`
 *     passava verde — a forma do anti-pattern 10 do CLAUDE.md. A R3 cobra
 *     `organization_id` em toda cadeia não-criadora que filtra sem carregar o
 *     tenant, ONDE ele é conhecido (código de request: sessão, token, fonte do
 *     webhook). Quem percorre todas as organizações por desenho (`ESTEIRAS`) ou
 *     lê linha de plataforma sem organização (`CHAVE_SEM_TENANT_LIBERADA`) sai
 *     por declaração com a razão escrita — no mesmo molde de `PLATAFORMA` e
 *     `SEM_FILTRO_LIBERADO`, e as duas listas só encolhem (guarda de órfão).
 *
 * `update`/`delete` por chave primária NÃO entram em R1 de propósito: a linha
 * já existe e foi (ou deveria ter sido) lida com escopo antes; exigir
 * `organization_id` em toda NOVA linha é o que R1 cobra. A mutação por id sem
 * tenant é o alvo da R3 — e o "ruído" que a segurava está nas dispensas
 * declaradas, não em omitir a régua. Quem a R1 cobra é a linha NOVA.
 *
 * ## Por que uma varredura, e não mais uma lista
 *
 * Lista fixa cobre as tabelas que alguém lembrou de escrever. O que define o
 * risco é o PAR: quem pega o cliente de serviço × que tabela alcança — e isso
 * muda a cada handler novo. A varredura lê as duas coisas do próprio código e
 * do próprio schema (`supabase/baseline.sql` + migrations), então tabela nova
 * com `organization_id` entra na régua sozinha.
 *
 * ## A varredura ATRAVESSA o cliente recebido por parâmetro
 *
 * A versão anterior media só o cliente CRIADO no arquivo. O handler do MCP
 * recebe o cliente pronto (`ctx.supabase`), e o arquivo dele nem contém
 * `createAdminClient` — a varredura pulava o arquivo inteiro. Era o ponto cego
 * que este arquivo declarava, e é por onde o defeito de 14/set nasceu.
 *
 * Agora a varredura usa `ehReceptorAdmin`, o mesmo predicado da cerca irmã de
 * `organizations`: ele resolve a ORIGEM (`createAdminClient()`), a ANOTAÇÃO do
 * parâmetro (`admin: ReturnType<typeof createAdminClient>`, inclusive alias
 * importado e membro herdado) e a PASSAGEM provada pela chamada. O contrato do
 * MCP é explícito em `lib/mcp/types.ts` (`supabase:
 * ReturnType<typeof createAdminClient>`), então `ctx.supabase` entra na régua
 * por dois caminhos: com o parâmetro ANOTADO (`ctx: McpContext`) e, desde a
 * cerca de 10/12, SEM anotação — quando o `ctx` é o segundo parâmetro de
 * `handler: async (input, ctx) => …` num objeto cuja variável é anotada com o
 * `McpToolDefinition` REAL (o binding importado resolve até `lib/mcp/types`).
 * Homônimo local no TOPO do arquivo, homônimo importado de outro módulo e
 * homônimo declarado em escopo interno (sombreando o import, inclusive depois do
 * uso) não contam — os controles S1–S7 provam as três recusas. A caixa do
 * caminho segue o sistema de arquivos: exata sempre vale; variante só entra no
 * Windows (E1–E2). Os controles dos dois caminhos
 * estão em "controles da régua: o ctx do handler MCP", no fim do arquivo. O que
 * continua fora está na lista abaixo, e cada item é uma decisão — não um
 * esquecimento.
 *
 * ## O que este arquivo NÃO mede (declarado, não escondido)
 *
 *   - `rpc(...)`: as funções são medidas por
 *     `tests/invariants/hardening-definer-varredura.test.ts` e pelos testes de
 *     ACL de cada domínio;
 *   - a PROCEDÊNCIA do `organization_id` (se veio de cookie/JWT/path token, e
 *     não do body). A régua cobra presença; a fonte continua matéria de revisão
 *     — o mesmo recorte do gate irmão;
 *   - o aceite de R1 olha a FORMA: um payload que ESPALHA uma linha que carrega
 *     `organization_id` passa, mesmo que a linha venha de outro tenant;
 *   - **R2 aceita QUALQUER filtro como escopo — inclusive só a chave.** Uma
 *     cadeia `admin.from("conversations").select().eq("id", x)` passa, sem
 *     `organization_id` nenhum. É exatamente a forma do anti-pattern 10 do
 *     CLAUDE.md, e a forma do defeito de 14/set. Medido na triagem, com a
 *     previsão escrita antes de rodar: tirar o filtro de org das duas buscas
 *     da conversa em `messages/_handler.ts` → 6/6 verde; tirar o filtro de org
 *     de uma rota com cliente admin LOCAL, deixando só `.eq("id")` → 6/6
 *     verde; tirar TODOS os filtros → vermelho em R2. Cobrar `organization_id`
 *     em toda leitura por chave era "o passo seguinte" — é hoje a **R3** acima:
 *     mesma varredura, régua nova, com as dispensas declaradas e revisáveis em
 *     `ESTEIRAS`/`CHAVE_SEM_TENANT_LIBERADA`.
 *     O defeito de 14/set segue guardado por um invariante de COMPORTAMENTO,
 *     `tests/invariants/envio-nao-alcanca-conversa-de-outro-tenant.test.ts`,
 *     não por esta varredura.
 *   - as formas de `ctx.supabase` que NÃO declaram a procedência do contrato:
 *     `satisfies McpToolDefinition`/`as McpToolDefinition` (sem anotação da
 *     variável), anotação qualificada (`mcp.McpToolDefinition`), o tipo
 *     re-exportado por outro módulo, `ctx["supabase"]`, `const { supabase } =
 *     ctx` e o alias `const db = ctx.supabase` seguido de `db.from(...)`.
 *     Medido em 10/12 (7bf2aa6e), cada uma dessas formas produz 0 cadeias: são
 *     o limite conhecido da regra sintática, não um esquecimento. Fechá-las
 *     exigiria o TypeChecker que a retomada recusou no caminho principal.
 *
 * ## O que foi RETIPADO nesta onda (e por que não há dispensa nova)
 *
 * `proporDadoDoContato`, `vencePropostasDeDado` e `propoeReativacao` recebem o
 * cliente de serviço e nenhuma chamada de produção lhes passa sessão. Os três
 * parâmetros passaram de `SupabaseClient` (tipo idêntico, origem não declarada)
 * para `ReturnType<typeof createAdminClient>`: o mapa de chamadas provou que só
 * o cliente admin os alcança, e a anotação é o que faz a régua enxergá-los.
 * Duas funções que recebem o mesmo cliente NÃO foram retipadas nesta onda e
 * seguem como ponto cego declarado, não escondido: `gravarTelefoneDeFichaVazia`
 * (privada de `proposta-de-dado.ts`) e `venceReativacoes` (em
 * `lib/leads/reactivation.ts`, chamada pelo cron `risk-watcher`). As duas
 * continuam declarando `SupabaseClient`; retipá-las é o passo seguinte.
 */

const RAIZES = ["app", "lib", "workers"] as const;

/** Métodos do PostgREST cujo primeiro argumento restringe a consulta. */
const FILTROS = new Set([
  "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in", "contains",
  "containedBy", "overlaps", "or", "and", "filter", "match", "not", "textSearch",
]);

const CRIAM_LINHA = new Set(["insert", "upsert"]);

const COLUNA_DO_TENANT = "organization_id";

/**
 * A superfície de PLATAFORMA. `/admin/**` opera cross-tenant por desenho (é o
 * painel de quem administra a instalação, não de quem a usa): ali a varredura
 * não cobra filtro de tenant. Declarado — e não silenciado — para que a lista
 * seja revisada quando a superfície mudar.
 */
const PLATAFORMA: readonly { caminho: string; motivo: string }[] = [
  {
    caminho: "app/api/v1/admin/",
    motivo:
      "Painel de plataforma: lê e opera vários tenants de propósito (tenants, " +
      "users, inbox, incidents, audit, lgpd, usage, impersonate), e é guardado " +
      "por papel de plataforma — não por RLS de organização.",
  },
];

/**
 * Exceções de R2 com a razão escrita. Só encolhe: cada entrada está dizendo por
 * que uma cadeia de service role alcança a tabela sem filtro e por que isso é
 * correto.
 */
const SEM_FILTRO_LIBERADO: readonly { arquivo: string; tabela: string; motivo: string }[] = [
  {
    arquivo: "app/admin/(protected)/extensoes/page.tsx",
    tabela: "organization_extensions",
    motivo:
      "A pergunta É cross-tenant: 'em quantas empresas esta extensão está ligada'. O " +
      "`select` traz apenas `installation_id,enabled` — nenhum nome, nenhum dado de " +
      "cliente, nenhuma coluna que identifique a organização —, e a tela mostra a " +
      "CONTAGEM, não a lista. Filtrar por uma organização responderia outra pergunta. " +
      "O gate é de papel, como nas irmãs de `/admin`: `is_platform_admin` no topo da " +
      "página e `notFound()` para o resto. " +
      "⚠️ A dispensa VENCE se a tela passar a mostrar QUAIS empresas: aí o `select` " +
      "carrega `organization_id` e volta a ser leitura de dado de inquilino, que " +
      "precisa de decisão própria sobre o que o dono da instalação pode ver.",
  },
];

/**
 * ESTEIRAS: fora da R3 (a R2 segue valendo). Percorrem todas as organizações
 * por desenho e pegam a linha por um claim, sem organização conhecida antes da
 * leitura. Só encolhe.
 */
const ESTEIRAS: readonly { caminho: string; motivo: string }[] = [
  {
    caminho: "app/api/v1/cron/",
    motivo:
      "Cron varre a instalação inteira e age sobre a linha que acabou de ler. " +
      "Guardado pelo segredo do cron e pela R2.",
  },
  {
    caminho: "workers/voice-agent/",
    motivo:
      "O Asterisk entrega só o id do canal. A linha de voice_calls é achada por " +
      "ele, e as escritas seguintes usam o id que essa leitura devolveu.",
  },
];

/**
 * Exceções da R3, cadeia a cadeia, com a razão escrita. Só encolhe.
 *
 * A cada entrada exige-se obrigatoriamente: `arquivo`, `tabela` e `funcao`.
 * A dispensa atinge apenas a função indicada; consultas a mesma tabela
 * sob outra função continuam sob a régua.
 */
const CHAVE_SEM_TENANT_LIBERADA: readonly {
  arquivo: string;
  tabela: string;
  funcao: string;
  motivo: string;
}[] = [
  // Exceções de longa data. A `funcao` casa com o nome que `funcaoQueContem`
  // extrai do nó que contém a cadeia — `SkillsPage` é o componente default da
  // página, `revertExtension` é o método do serviço de extensões.
  {
    arquivo: "app/app/ai/skills/page.tsx",
    tabela: "skill_versions",
    funcao: "SkillsPage",
    motivo:
      "Segunda busca: os ids vêm de `skill_pointers` já escopada — a ponteira " +
      "da organização ativa e a de plataforma (`organization_id` nulo) —, então " +
      "`.in(\"id\", …)` só alcança versões que a consulta anterior podia ver. " +
      "A versão é imutável e o aviso de versão nova é por `name`, como no " +
      "GET /api/v1/ai/skills.",
  },
  {
    arquivo: "lib/extensions/service.ts",
    tabela: "extension_operations",
    funcao: "revertExtension",
    motivo:
      "Operação de extensão é da instalação, com organization_id nulo nas de " +
      "plataforma. A rota de revert é guardada por papel de plataforma.",
  },
  {
    arquivo: "lib/mcp/servidor-externo/do-agente/revogacao.ts",
    tabela: "mcp_oauth_pedidos",
    funcao: "revogarVencidas",
    motivo:
      "Poda de pedidos de autorização expirados: a rodada do cron varre a " +
      "instalação inteira e apaga por `expira_em`, sem organização conhecida " +
      "antes da leitura — mesma razão das ESTEIRAS, mas o arquivo vive em " +
      "`lib/mcp` porque é chamado pelo cron. A leitura anterior (`contato_mcp_credenciais`) " +
      "traz `organization_id` e é filtrada adiante. A dispensa é restrita a " +
      "`revogarVencidas`; outras funções que escrevem/leem `mcp_oauth_pedidos` " +
      "continuam sob a régua.",
  },
  {
    arquivo: "app/api/v1/system/agent/route.ts",
    tabela: "messages",
    funcao: "indicadoresDeUso",
    motivo:
      "Rota de plataforma guardada pelo segredo interno do host (#5562): a " +
      "pergunta é se a INSTALAÇÃO está em uso antes de atualizar, então a leitura " +
      "varre todas as organizações de propósito. Só sai um código agregado " +
      "(`atividade_recente`/`atendimento_em_andamento`), nunca linha nem " +
      "organization_id. A dispensa é restrita a `indicadoresDeUso`.",
  },
  {
    arquivo: "app/api/v1/system/agent/route.ts",
    tabela: "crm_lead_activities",
    funcao: "indicadoresDeUso",
    motivo:
      "Rota de plataforma guardada pelo segredo interno do host (#5562): a " +
      "pergunta é se a INSTALAÇÃO está em uso antes de atualizar, então a leitura " +
      "varre todas as organizações de propósito. Só sai um código agregado " +
      "(`atividade_recente`/`atendimento_em_andamento`), nunca linha nem " +
      "organization_id. A dispensa é restrita a `indicadoresDeUso`.",
  },
  {
    arquivo: "app/api/v1/system/agent/route.ts",
    tabela: "ai_agent_runs",
    funcao: "indicadoresDeUso",
    motivo:
      "Rota de plataforma guardada pelo segredo interno do host (#5562): a " +
      "pergunta é se a INSTALAÇÃO está em uso antes de atualizar, então a leitura " +
      "varre todas as organizações de propósito. Só sai um código agregado " +
      "(`atividade_recente`/`atendimento_em_andamento`), nunca linha nem " +
      "organization_id. A dispensa é restrita a `indicadoresDeUso`.",
  },
  {
    arquivo: "lib/nuvemshop/loja-em-varias-empresas.ts",
    tabela: "api_audit_log",
    funcao: "lojaTrocouDeEmpresaRecentemente",
    motivo:
      "A trava do `store/redact` cruza organizações por desenho: a linha " +
      "`nuvemshop.store_released_to_other_org` mora na organização que PERDEU a " +
      "loja, nunca na do pedido. Só leitura, por `action` + `store_id`, devolvendo " +
      "apenas se existe; nada da outra organização sai da função. O " +
      "`.not(\"organization_id\", \"is\", null)` da cadeia reduz ruído e não escopa.",
  },
];

interface Cadeia {
  arquivo: string;
  linha: number;
  tabela: string;
  cliente: string;
  /** Função que CONTÉM a cadeia — é o que a dispensa por função restringe. */
  funcao: string;
  /** `insert`/`upsert` — a linha nova entra aqui. */
  criaLinha: boolean;
  /** Método que restringe (com argumento) em algum passo da cadeia. */
  filtra: boolean;
  /** `organization_id` no filtro, no payload, no `onConflict` ou na declaração do payload. */
  carregaOTenant: boolean;
}

function arquivosDeSchema(): string[] {
  const dir = path.join(RAIZ_DO_REPO, "supabase", "migrations");
  let migrations: string[] = [];
  try {
    migrations = readdirSync(dir).filter((n) => n.endsWith(".sql"));
  } catch {
    migrations = []; // sem migrations — o baseline abaixo segue valendo
  }
  return ["supabase/baseline.sql", ...migrations.sort().map((n) => `supabase/migrations/${n}`)];
}

/**
 * As tabelas que carregam `organization_id` — lidas do SQL, não declaradas à
 * mão: tabela nova com a coluna entra na régua sem ninguém editar esta lista.
 */
function tabelasTenantAware(): Set<string> {
  const nomes = new Set<string>();
  for (const rel of arquivosDeSchema()) {
    let sql = "";
    try {
      sql = readFileSync(path.join(RAIZ_DO_REPO, rel), "utf8");
    } catch {
      continue;
    }
    for (const m of sql.matchAll(
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(([\s\S]*?)\n[ \t]*\);/gi,
    )) {
      if (/\borganization_id\b/.test(m[2] ?? "")) nomes.add(m[1] ?? "");
    }
    for (const m of sql.matchAll(
      /alter\s+table\s+(?:only\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?[\s\S]{0,400}?add\s+column\s+(?:if\s+not\s+exists\s+)?"?organization_id"?/gi,
    )) {
      nomes.add(m[1] ?? "");
    }
  }
  nomes.delete("");
  return nomes;
}

/** Os identificadores usados numa expressão — inclusive dentro de objeto/array. */
function identificadores(no: ts.Expression, acc: Set<string>): void {
  if (ts.isIdentifier(no)) {
    acc.add(no.text);
    return;
  }
  if (ts.isArrayLiteralExpression(no)) {
    for (const e of no.elements) identificadores(e, acc);
    return;
  }
  if (ts.isObjectLiteralExpression(no)) {
    for (const p of no.properties) {
      if (ts.isSpreadAssignment(p)) identificadores(p.expression, acc);
      else if (ts.isPropertyAssignment(p)) identificadores(p.initializer, acc);
      else if (ts.isShorthandPropertyAssignment(p)) acc.add(p.name.text);
    }
    return;
  }
  if (ts.isCallExpression(no)) {
    // O NOME da função também entra: o payload pode ser o RESULTADO de um
    // helper do próprio arquivo (`insert(avisoDaCentral({ tarefa }))`), e é no
    // retorno dele que o tenant mora. Sem isto, R1 acusaria código correto.
    if (ts.isIdentifier(no.expression)) acc.add(no.expression.text);
    for (const a of no.arguments) identificadores(a, acc);
    return;
  }
  if (ts.isPropertyAccessExpression(no)) identificadores(no.expression, acc);
}

/**
 * O texto da declaração de um nome NO MESMO arquivo.
 *
 * É o que faz a régua enxergar a forma real da casa: o payload quase nunca é um
 * objeto inline, ele é uma variável construída três linhas acima (`rows`,
 * `insertRow`, `linha`) — e ler só a cadeia daria vermelho em código correto.
 */
function textoDaDeclaracao(fonte: ts.SourceFile, nome: string): string {
  let texto = "";
  const visitar = (no: ts.Node): void => {
    if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.name.text === nome &&
      no.initializer !== undefined
    ) {
      texto += `${no.initializer.getText(fonte)}\n`;
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return texto;
}

/**
 * O texto dos `return` de uma função declarada no arquivo.
 *
 * O payload de R1 nem sempre é variável nem objeto inline: pode ser o RESULTADO
 * de um helper puro do próprio arquivo (`insert(avisoDaCentral({ tarefa }))`). O
 * que carrega o tenant está no objeto que a função devolve, algumas telas acima.
 * Ler só a cadeia daria vermelho em código correto; aqui a régua segue o retorno,
 * como já segue a declaração da variável.
 */
function textoDoRetornoDaFuncao(fonte: ts.SourceFile, nome: string): string {
  let texto = "";
  const visitar = (no: ts.Node): void => {
    let corpo: ts.ConciseBody | undefined;
    if (ts.isFunctionDeclaration(no) && no.name?.text === nome) {
      corpo = no.body;
    } else if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.name.text === nome &&
      no.initializer !== undefined &&
      (ts.isArrowFunction(no.initializer) || ts.isFunctionExpression(no.initializer))
    ) {
      corpo = no.initializer.body;
    }
    if (corpo !== undefined) {
      if (ts.isBlock(corpo)) {
        const retornos: ts.Expression[] = [];
        const colher = (n: ts.Node): void => {
          if (ts.isReturnStatement(n) && n.expression !== undefined) retornos.push(n.expression);
          ts.forEachChild(n, colher);
        };
        colher(corpo);
        for (const r of retornos) texto += `${r.getText(fonte)}\n`;
      } else {
        texto += `${corpo.getText(fonte)}\n`;
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return texto;
}

function analisar(caminho: string, doTenant: ReadonlySet<string>): Cadeia[] {
  const texto = readFileSync(caminho, "utf8");
  // O arquivo do handler do MCP NÃO contém `createAdminClient` — o cliente chega
  // por `ctx.supabase`. Por isso o atalho de desempenho olha `.from(`, não a
  // fábrica: procurar a fábrica aqui era o que cegava a varredura.
  if (!texto.includes(".from(")) return [];

  const fonte = ts.createSourceFile(caminho, texto, ts.ScriptTarget.Latest, true);
  return analisarFonte(fonte, caminho, doTenant);
}

/**
 * O nome da função que CONTÉM o nó — subindo pelos pais até o primeiro
 * function-like nomeado. É o que permite a dispensa ser presa a uma função
 * (`revogarVencidas`) em vez do arquivo inteiro.
 */
function funcaoQueContem(no: ts.Node): string {
  let atual: ts.Node | undefined = no.parent;
  while (atual !== undefined) {
    if (ts.isFunctionDeclaration(atual) && atual.name !== undefined) return atual.name.text;
    if (ts.isMethodDeclaration(atual) && ts.isIdentifier(atual.name)) return atual.name.text;
    if (ts.isFunctionExpression(atual) || ts.isArrowFunction(atual)) {
      const pai = atual.parent;
      if (pai !== undefined && ts.isVariableDeclaration(pai) && ts.isIdentifier(pai.name)) return pai.name.text;
      if (pai !== undefined && ts.isPropertyAssignment(pai) && ts.isIdentifier(pai.name)) return pai.name.text;
    }
    atual = atual.parent;
  }
  return "(modulo)";
}

function analisarFonte(fonte: ts.SourceFile, caminho: string, doTenant: ReadonlySet<string>): Cadeia[] {
  const escopo = escopoDeTipos(fonte);
  const caminhos = caminhosDoClienteAdmin(fonte);
  const cadeias: Cadeia[] = [];

  const visitar = (no: ts.Node): void => {
    if (
      ts.isCallExpression(no) &&
      ts.isPropertyAccessExpression(no.expression) &&
      no.expression.name.text === "from"
    ) {
      const argumento = no.arguments[0];
      const receptor = no.expression.expression;
      if (
        argumento !== undefined &&
        ts.isStringLiteral(argumento) &&
        doTenant.has(argumento.text) &&
        ehReceptorAdmin(receptor, fonte, escopo, caminhos)
      ) {
        const passos = passosDaCadeia(no);
        const comArgumento = passos.filter((p) => p.chamada.arguments.length > 0);
        const filtra = comArgumento.some((p) => FILTROS.has(p.metodo));
        const criaLinha = passos.some((p) => CRIAM_LINHA.has(p.metodo));

        // O que o autor ESCREVEU na cadeia: payload inline, `onConflict` e o
        // argumento de cada filtro. Uma variável de payload não aparece aqui —
        // é o caso que `textoDaDeclaracao` cobre.
        const ultima = passos.length > 0 ? (passos[passos.length - 1] as { chamada: ts.CallExpression }) : null;
        const fim = ultima === null ? no.getEnd() : ultima.chamada.getEnd();
        // `.not("organization_id", "is", null)` diz "a linha tem ALGUMA
        // organização", não "é desta": não escopa, e o argumento da negação sai
        // do texto antes de procurar a coluna do tenant.
        let textoDaCadeia = fonte.text.slice(no.getStart(), fim);
        for (const negacao of passos.filter((p) => p.metodo === "not")) {
          const args = negacao.chamada.arguments;
          textoDaCadeia = textoDaCadeia.replace(fonte.text.slice(args.pos, args.end), "");
        }

        let carregaOTenant = textoDaCadeia.includes(COLUNA_DO_TENANT);
        if (!carregaOTenant) {
          const nomes = new Set<string>();
          for (const p of comArgumento) {
            const primeiro = p.chamada.arguments[0];
            if (primeiro !== undefined) identificadores(primeiro, nomes);
          }
          for (const nome of nomes) {
            const textoDaFonte = textoDaDeclaracao(fonte, nome) + textoDoRetornoDaFuncao(fonte, nome);
            if (textoDaFonte.includes(COLUNA_DO_TENANT)) {
              carregaOTenant = true;
              break;
            }
          }
        }

        cadeias.push({
          arquivo: caminhoRelativo(caminho),
          linha: fonte.getLineAndCharacterOfPosition(no.getStart()).line + 1,
          tabela: argumento.text,
          cliente: caminhoDaCadeia(receptor) ?? raizDaCadeia(receptor) ?? "(inline)",
          funcao: funcaoQueContem(no),
          criaLinha,
          filtra,
          carregaOTenant,
        });
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return cadeias;
}

const DO_TENANT = tabelasTenantAware();
const ARQUIVOS = arquivosDeCodigo(RAIZES);
const CADEIAS = ARQUIVOS.flatMap((a) => analisar(a, DO_TENANT));

const emPlataforma = (c: Cadeia): boolean => PLATAFORMA.some((p) => c.arquivo.startsWith(p.caminho));

/** Uma linha por achado, para a falha dizer ONDE — e não só QUANTOS. */
const descreverCadeia = (c: Cadeia): string => `${c.arquivo}:${c.linha} ${c.tabela}`;

const escritasSemTenant = CADEIAS.filter((c) => c.criaLinha && !c.carregaOTenant);
const semFiltroNenhum = CADEIAS.filter((c) => !c.criaLinha && !c.filtra && !c.carregaOTenant)
  .filter((c) => !emPlataforma(c))
  .filter((c) => !SEM_FILTRO_LIBERADO.some((e) => e.arquivo === c.arquivo && e.tabela === c.tabela));

const emEsteira = (c: Cadeia): boolean => ESTEIRAS.some((e) => c.arquivo.startsWith(e.caminho));

/** Toda cadeia que filtra por ALGO que não é o tenant — a forma da R3. */
const porChaveSemTenant = CADEIAS.filter((c) => !c.criaLinha && c.filtra && !c.carregaOTenant);

/** R3: a mesma forma, menos o que está declarado (plataforma, esteira, exceção). */
const chaveSemTenant = porChaveSemTenant
  .filter((c) => !emPlataforma(c))
  .filter((c) => !emEsteira(c))
  .filter((c) => !CHAVE_SEM_TENANT_LIBERADA.some((e) => e.arquivo === c.arquivo && e.tabela === c.tabela && e.funcao === c.funcao));

describe("o cliente de serviço também responde ao tenant", () => {
  it("a varredura enxerga o schema e os arquivos (guarda de vacuidade)", () => {
    // Sem isto, um regex que deixasse de casar (ou um caminho de schema
    // renomeado) faria as asserções abaixo passarem por AUSÊNCIA de dado —
    // verde de instrumento cego. As duas tabelas do episódio são o piso.
    expect(ARQUIVOS.length).toBeGreaterThan(500);
    expect(DO_TENANT.size).toBeGreaterThan(50);
    // Módulos opcionais criam tabelas dentro de blocos SQL. O fechamento pode ter recuo.
    for (const tabela of ["amigo_patient_links", "amigo_appointment_links", "amigo_operations", "feegow_recibos"]) {
      expect(DO_TENANT.has(tabela), tabela).toBe(true);
    }
    expect(DO_TENANT.has("conversations")).toBe(true);
    expect(DO_TENANT.has("messages")).toBe(true);
  });

  it(
    "a varredura enxerga quem pega o cliente de serviço (controle positivo)",
    () => {
      const comAdmin = ARQUIVOS.filter(
        (a) => nomesDoClienteAdmin(ts.createSourceFile(a, readFileSync(a, "utf8"), ts.ScriptTarget.Latest, true)).size > 0,
      );
      expect(comAdmin.length).toBeGreaterThan(100);
      expect(CADEIAS.length, "nenhuma cadeia de service role medida — a régua cegou").toBeGreaterThan(80);
    },
    // Relê ~3 mil arquivos só para este controle. Isolado custa ~4 s; sob a
    // suíte inteira em paralelo passa dos 15 s do teto padrão, e o timeout não
    // diz nada sobre o produto. O teto maior é da VARREDURA, não da asserção.
    60_000,
  );

  it("a varredura atravessa o cliente recebido por parâmetro (controle positivo)", () => {
    // O caminho do MCP: o handler não CRIA o cliente, recebe `ctx.supabase`. Se a
    // régua voltar a olhar só `createAdminClient`, este número cai a zero.
    const porParametro = CADEIAS.filter((c) => c.cliente === "ctx.supabase");
    // 61 medido em 10/12: 27 com `ctx: McpContext` + 34 reconhecidas pelo
    // contrato de `McpToolDefinition`. O piso é 60, não 61, porque uma cadeia
    // pode sair numa refatoração legítima; o que não pode é a régua voltar ao
    // patamar de antes da regra (27) e seguir verde.
    expect(
      porParametro.length,
      "cadeia de `ctx.supabase` sumiu da varredura — o cliente por parâmetro voltou a ser ponto cego",
    ).toBeGreaterThanOrEqual(60);

    // Gêmeo conhecido: uma leitura real do MCP que carrega o tenant.
    const gemeo = porParametro.find(
      (c) => c.arquivo === "lib/mcp/tools/agentes.ts" && c.tabela === "ai_agent_versions",
    );
    expect(gemeo, "a leitura de versões do MCP sumiu — a régua perdeu a referência").toBeDefined();
    expect(gemeo?.carregaOTenant).toBe(true);
  });

  it("a varredura reconhece o payload que carrega o tenant (controle positivo)", () => {
    // Gêmeo conhecido: o worker monta a linha da mensagem numa variável
    // (`insertRow`) com `organization_id` e só depois insere. Se ele aparecer
    // como achado, a régua está lendo a cadeia e não a declaração.
    const gemeo = CADEIAS.find(
      (c) => c.arquivo === "workers/ai-response-worker.ts" && c.tabela === "messages" && c.criaLinha,
    );
    expect(gemeo, "a inserção da mensagem no worker sumiu — a régua perdeu a referência").toBeDefined();
    expect(gemeo?.carregaOTenant).toBe(true);
  });

  it("R1: nenhuma linha nova entra em tabela tenant-aware sem o tenant", () => {
    expect(
      escritasSemTenant.map(descreverCadeia),
      "Cadeia de service role que CRIA linha em tabela com `organization_id` sem " +
        "carregar o tenant. A RLS não vai barrar — o service role a contorna por " +
        `desenho. Ponha \`${COLUNA_DO_TENANT}\` no payload (ou no \`onConflict\`) do que ` +
        "está sendo inserido, resolvido de fonte confiável.",
    ).toEqual([]);
  });

  it("R2: nenhuma cadeia de service role varre tabela tenant-aware sem filtro", () => {
    expect(
      semFiltroNenhum.map(descreverCadeia),
      "Cadeia de service role sem filtro NENHUM: ela alcança a tabela inteira, de " +
        "todos os tenants. Filtre pela coluna que amarra a linha ao escopo já " +
        'validado (`.eq("organization_id", …)` ou a chave do agregado) — ou ' +
        "declare a superfície em PLATAFORMA/SEM_FILTRO_LIBERADO com a razão escrita.",
    ).toEqual([]);
  });

  it("R3: cadeia de service role por chave carrega o tenant onde ele é conhecido", () => {
    expect(
      chaveSemTenant.map(descreverCadeia),
      "Cadeia de service role que filtra por OUTRA coluna sem `organization_id`: um id adivinhado " +
        "ou vindo do body alcança a linha de outra organização. Acrescente " +
        '`.eq("organization_id", …)` com a organização já resolvida (sessão, token, fonte do ' +
        "webhook), ou declare em ESTEIRAS / CHAVE_SEM_TENANT_LIBERADA com a razão escrita.",
    ).toEqual([]);
  });

  it("as declarações continuam válidas e sem nome órfão", () => {
    for (const p of PLATAFORMA) {
      const alcancadas = CADEIAS.filter((c) => c.arquivo.startsWith(p.caminho));
      expect(
        alcancadas.length,
        `\`${p.caminho}\` está declarada como superfície de plataforma e não tem mais cadeia nenhuma — remova a declaração`,
      ).toBeGreaterThan(0);
      expect(p.motivo.trim().length, `declaração sem razão escrita: ${p.caminho}`).toBeGreaterThan(20);
    }
    for (const e of SEM_FILTRO_LIBERADO) {
      const achado = CADEIAS.find((c) => c.arquivo === e.arquivo && c.tabela === e.tabela && !c.filtra);
      expect(
        achado,
        `exceção órfã: \`${e.arquivo}\` já não alcança \`${e.tabela}\` sem filtro — remova de SEM_FILTRO_LIBERADO`,
      ).toBeDefined();
      expect(e.motivo.trim().length, `exceção sem razão escrita: ${e.arquivo}`).toBeGreaterThan(20);
    }
    for (const e of ESTEIRAS) {
      const alcancadas = porChaveSemTenant.filter(
        (c) => !emPlataforma(c) && c.arquivo.startsWith(e.caminho),
      );
      expect(
        alcancadas.length,
        `esteira órfã: \`${e.caminho}\` não alcança mais nenhuma cadeia por chave sem tenant — remova de ESTEIRAS`,
      ).toBeGreaterThan(0);
      expect(e.motivo.trim().length, `esteira sem razão escrita: ${e.caminho}`).toBeGreaterThan(20);
    }
    for (const e of CHAVE_SEM_TENANT_LIBERADA) {
      const achado = porChaveSemTenant.find((c) => c.arquivo === e.arquivo && c.tabela === e.tabela && c.funcao === e.funcao);
      expect(
        achado,
        `exceção órfã: \`${e.arquivo}\` já não alcança \`${e.tabela}\` sem o tenant — remova de CHAVE_SEM_TENANT_LIBERADA`,
      ).toBeDefined();
      expect(e.motivo.trim().length, `exceção sem razão escrita: ${e.arquivo}`).toBeGreaterThan(20);
    }
  });
});

/**
 * CONTROLES EM MEMÓRIA — a régua provando a si mesma, sem depender do repo.
 *
 * A varredura real responde "o código de hoje passa?". Estes casos respondem a
 * outra pergunta: "a régua ainda DISTINGUE o cliente admin do de sessão, e o
 * payload que carrega o tenant do que não carrega?". Sem eles, um resolvedor que
 * passasse a aceitar qualquer parâmetro daria verde em tudo — e o verde não
 * significaria nada.
 */
describe("controles da régua: o parâmetro entra e sai pelo TIPO", () => {
  const TENANT = new Set(["coisas"]);
  const analisarTexto = (codigo: string): Cadeia[] =>
    analisarFonte(
      ts.createSourceFile("controle.ts", codigo, ts.ScriptTarget.Latest, true),
      "controle.ts",
      TENANT,
    );

  it("enxerga o cliente admin recebido por parâmetro (controle positivo)", () => {
    const cadeias = analisarTexto(`
      import type { createAdminClient } from "@/lib/supabase/admin";
      export async function f(admin: ReturnType<typeof createAdminClient>) {
        await admin.from("coisas").insert({ id: 1 });
      }
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.cliente).toBe("admin");
    expect(cadeias[0]?.criaLinha).toBe(true);
    expect(cadeias[0]?.carregaOTenant).toBe(false);
  });

  it("NÃO confunde o cliente de SESSÃO com o de serviço (controle negativo)", () => {
    const cadeias = analisarTexto(`
      import type { SupabaseClient } from "@supabase/supabase-js";
      export async function f(admin: SupabaseClient) {
        await admin.from("coisas").insert({ id: 1 });
      }
    `);
    expect(cadeias).toHaveLength(0);
  });

  it("C1: atribui a cadeia à FUNÇÃO que a contém, não ao arquivo", () => {
    // A dispensa por função só é estreita se o nome da função for correto: duas
    // cadeias no MESMO arquivo, em funções diferentes, precisam sair com nomes
    // diferentes — senão liberar uma libera a outra.
    const cadeias = analisarTexto(`
      import type { createAdminClient } from "@/lib/supabase/admin";
      export async function revogarVencidas(admin: ReturnType<typeof createAdminClient>) {
        await admin.from("coisas").delete().eq("id", 1);
      }
      export async function outraFuncao(admin: ReturnType<typeof createAdminClient>) {
        await admin.from("coisas").delete().eq("id", 2);
      }
    `);
    expect(cadeias.map((c) => c.funcao).sort()).toEqual(["outraFuncao", "revogarVencidas"]);
  });

  it("C2: entrada existente perdendo a classificação é reprovada", () => {
    // Simula remover a anotação admin: a mesma cadeia deixa de ser medida, e o
    // inventário irmão acusa a entrada que sumiu.
    const cadeias = analisarTexto(`
      import type { SupabaseClient } from "@supabase/supabase-js";
      export async function f(admin: SupabaseClient) {
        await admin.from("coisas").select("*");
      }
    `);
    expect(cadeias).toHaveLength(0);
  });

  it("`.not(organization_id, is, null)` NÃO carrega o tenant (controle negativo de R3)", () => {
    const cadeias = analisarTexto(`
      import type { createAdminClient } from "@/lib/supabase/admin";
      export async function f(admin: ReturnType<typeof createAdminClient>, loja: string) {
        await admin.from("coisas").select("id").eq("loja", loja).not("organization_id", "is", null);
      }
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.carregaOTenant).toBe(false);
  });

  it("acompanha o retorno de um helper local no payload (controle positivo de R1)", () => {
    const cadeias = analisarTexto(`
      import type { createAdminClient } from "@/lib/supabase/admin";
      function linha(t: { organization_id: string }) {
        return { organization_id: t.organization_id, id: 1 };
      }
      export async function f(admin: ReturnType<typeof createAdminClient>, t: { organization_id: string }) {
        await admin.from("coisas").insert(linha(t));
      }
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.criaLinha).toBe(true);
    expect(cadeias[0]?.carregaOTenant).toBe(true);
  });
});

/**
 * CONTROLES DO `ctx` DO HANDLER MCP — o segundo parâmetro que só o CONTEXTO tipa.
 *
 * O handler de ferramenta MCP não anota `ctx`: o tipo vem de
 * `handler: (input, ctx: McpContext) => …` em `lib/mcp/types.ts`, e o despacho é
 * dinâmico (`tool.handler(args, ctx)`). Enquanto a régua exigia anotação no
 * parâmetro, `ctx.supabase` era ponto cego — o limite declarado no topo deste
 * arquivo. Os casos abaixo fixam o CONTRATO da regra que fecha essa forma,
 * sobretudo pelo lado que ela NÃO pode aceitar:
 *
 *   - PROCEDÊNCIA: o nome do tipo sozinho não vale. `McpToolDefinition` local
 *     (`interface` ou `type`), homônimo importado de outro módulo e homônimo que
 *     SOMBREIA o import em escopo interno (`type`/`interface`/`class`/`enum`/
 *     `namespace` ou type parameter) ficam fora; conta só o binding cujo `import`
 *     resolve no módulo de verdade e cujo nome o `tsc` veria naquele ponto;
 *   - POSIÇÃO: `ctx` é o SEGUNDO parâmetro;
 *   - FORMA: a variável do objeto precisa estar ANOTADA e a propriedade precisa
 *     se chamar `handler`.
 *
 * O caminho da fonte sintética é ABSOLUTO e mora em `lib/mcp/tools/` de
 * propósito. Dos 29 arquivos reais que importam `McpToolDefinition`, 24 usam
 * caminho relativo (`../types`); com um `fileName` solto a resolução do módulo
 * não tem de onde partir, e um controle que passasse assim não provaria a
 * varredura real — foi exatamente o erro que a primeira simulação comitou
 * (comparar a STRING do especificador reconhece zero).
 */
describe("controles da régua: o ctx do handler MCP", () => {
  const TENANT = new Set(["coisas"]);
  const CAMINHO_DO_CONTROLE = path.join(RAIZ_DO_REPO, "lib/mcp/tools/controle.ts");

  /** A fonte sintética finge morar em `lib/mcp/tools/` para `../types` resolver no repo. */
  const analisarHandler = (codigo: string): Cadeia[] =>
    analisarFonte(
      ts.createSourceFile(CAMINHO_DO_CONTROLE, codigo, ts.ScriptTarget.Latest, true),
      CAMINHO_DO_CONTROLE,
      TENANT,
    );

  /** A forma exata da R3: filtra por chave, não cria linha e não carrega o tenant. */
  const naFormaR3 = (c: Cadeia): boolean => !c.criaLinha && c.filtra && !c.carregaOTenant;

  it("A: `ctx.supabase` com `McpToolDefinition` importado por caminho RELATIVO", () => {
    // A forma majoritária do repo (24 de 29 arquivos). Um resolvedor que compare
    // o especificador do import — e não o CAMINHO do módulo — reconhece zero here.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.arquivo).toBe("lib/mcp/tools/controle.ts");
    expect(cadeias[0]?.cliente).toBe("ctx.supabase");
    expect(cadeias.filter(naFormaR3)).toHaveLength(1);
  });

  it('B: `.schema("public")` sobre `ctx.supabase` segue a mesma cadeia', () => {
    // O `.schema(...)` já é atravessado pela recursão do caso 1 quando o cliente
    // é um parâmetro anotado; aqui a pergunta é se ela continua valendo quando o
    // cliente chega pelo `ctx`.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.schema("public").from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias.filter(naFormaR3)).toHaveLength(1);
  });

  it("C: reconhece quando o import RENOMEIA o binding (`McpToolDefinition as Tool`)", () => {
    // O que identifica o contrato é o nome EXPORTADO, não o nome local: quem lê
    // só o identificador da anotação perde esta forma.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition as Tool } from "../types";

      export const ferramenta: Tool = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.cliente).toBe("ctx.supabase");
    expect(cadeias.filter(naFormaR3)).toHaveLength(1);
  });

  it("D: reconhece o import pelo ALIAS do projeto (`@/lib/mcp/types`)", () => {
    // A outra forma real de import (5 dos 29 arquivos). O `@/` resolve pela raiz
    // do repo, não pelo diretório de quem importa: o controle A cobre o caminho
    // relativo, este cobre o alias, e os dois juntos fecham as 29 ocorrências.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "@/lib/mcp/types";

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias[0]?.cliente).toBe("ctx.supabase");
    expect(cadeias.filter(naFormaR3)).toHaveLength(1);
  });

  it("N1: NÃO aceita `interface` local com o nome do contrato", () => {
    const cadeias = analisarHandler(`
      interface McpToolDefinition {
        handler: (input: unknown, ctx: unknown) => Promise<void>;
      }

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "nome de tipo local não é procedência: a regra casou pelo NOME").toHaveLength(0);
  });

  it("N2: NÃO aceita `type` local com o nome do contrato", () => {
    const cadeias = analisarHandler(`
      type McpToolDefinition = {
        handler: (input: unknown, ctx: unknown) => Promise<void>;
      };

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "alias de tipo local não é procedência: a regra casou pelo NOME").toHaveLength(0);
  });

  it("N3: NÃO aceita homônimo importado de OUTRO módulo", () => {
    // O módulo não existe de propósito: o binding tem o MESMO nome do real, e só
    // a resolução do caminho separa os dois. Regra que aceite pelo nome passa.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "./outro-modulo";

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "import de outro módulo casou pelo NOME em vez do caminho").toHaveLength(0);
  });

  it("N4: NÃO aceita `ctx` como PRIMEIRO parâmetro", () => {
    // O contrato de `McpToolDefinition.handler` tipa o SEGUNDO parâmetro. Aceitar
    // o primeiro transformaria qualquer `ctx` de assinatura caseira em cliente
    // admin.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export const ferramenta: McpToolDefinition = {
        handler: async (ctx, _input) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "`ctx` fora da posição do contrato foi aceito").toHaveLength(0);
  });

  it("N5: NÃO aceita segundo parâmetro ANOTADO como `{ supabase: SupabaseClient }`", () => {
    // A anotação explícita é o caminho ANTIGO da régua: `SupabaseClient` não é o
    // cliente de serviço, e o tipo contextual do handler não está em jogo aqui.
    const cadeias = analisarHandler(`
      import type { SupabaseClient } from "@supabase/supabase-js";
      import type { McpToolDefinition } from "../types";

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx: { supabase: SupabaseClient }) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "cliente de SESSÃO anotado à mão foi aceito como admin").toHaveLength(0);
  });

  it("N6: NÃO aceita objeto com `handler` sem a variável ANOTADA", () => {
    // Sem a anotação não há como provar que aquele objeto é uma ferramenta MCP:
    // o mesmo formato serve a qualquer handler de qualquer runtime.
    const cadeias = analisarHandler(`
      export const ferramenta = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "objeto sem anotação foi aceito como ferramenta MCP").toHaveLength(0);
  });

  it("N7: NÃO aceita propriedade com nome diferente de `handler`", () => {
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export const ferramenta: McpToolDefinition = {
        executar: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };
    `);
    expect(cadeias, "propriedade fora do contrato foi aceita como `handler`").toHaveLength(0);
  });

  /**
   * SOMBREAMENTO do nome de tipo.
   *
   * `escopo.importados` é um mapa do ARQUIVO: o import do contrato no topo e um
   * `type`/`interface` homônimo dentro de uma função convivem no mapa e são
   * nomes DIFERENTES para o `tsc`. A regra consultava o mapa só pelo texto, então
   * aceitava a anotação que aponta para a sombra. O primeiro controle é o lado
   * positivo (a sombra só conta com o NOME certo); os demais fixam o negativo.
   */
  it("S1: aceita o import real quando o arquivo declara outro tipo local (nome diferente)", () => {
    // O lado positivo do sombreamento: a caminhada léxica não pode recusar por
    // qualquer tipo local — só pelo homônimo.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      interface OutraFerramenta {
        handler: (input: unknown, ctx: { supabase: unknown }) => Promise<void>;
      }

      export const ferramenta: McpToolDefinition = {
        handler: async (_input, ctx) => {
          await ctx.supabase.from("coisas").select().eq("id", 1);
        },
      };

      void (undefined as unknown as OutraFerramenta);
    `);
    expect(cadeias).toHaveLength(1);
    expect(cadeias.filter(naFormaR3)).toHaveLength(1);
  });

  it("S2: NÃO aceita `type` homônimo declarado dentro de FUNÇÃO", () => {
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export function monta() {
        type McpToolDefinition = {
          handler: (input: unknown, ctx: { supabase: unknown }) => Promise<void>;
        };
        const ferramenta: McpToolDefinition = {
          handler: async (_input, ctx) => {
            await ctx.supabase.from("coisas").select().eq("id", 1);
          },
        };
        return ferramenta;
      }
    `);
    expect(cadeias, "sombra de `type` dentro de função foi aceita como o contrato importado").toHaveLength(0);
  });

  it("S3: NÃO aceita `interface` homônima declarada dentro de BLOCO", () => {
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      {
        interface McpToolDefinition {
          handler: (input: unknown, ctx: { supabase: unknown }) => Promise<void>;
        }
        const ferramenta: McpToolDefinition = {
          handler: async (_input, ctx) => {
            await ctx.supabase.from("coisas").select().eq("id", 1);
          },
        };
        void ferramenta;
      }
    `);
    expect(cadeias, "sombra de `interface` em bloco foi aceita como o contrato importado").toHaveLength(0);
  });

  it("S4: NÃO aceita homônimo declarado DEPOIS do uso", () => {
    // No TS o nome de tipo vale no bloco inteiro; a posição não decide. Caminhada
    // que pare no primeiro uso e só olhe para trás aceitaria este caso.
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      {
        const ferramenta: McpToolDefinition = {
          handler: async (_input, ctx) => {
            await ctx.supabase.from("coisas").select().eq("id", 1);
          },
        };
        type McpToolDefinition = {
          handler: (input: unknown, ctx: { supabase: unknown }) => Promise<void>;
        };
        void ferramenta;
      }
    `);
    expect(cadeias, "sombra declarada depois do uso foi aceita como o contrato importado").toHaveLength(0);
  });

  it("S5: NÃO aceita a sombra COMPILÁVEL (`ctx: { supabase: SupabaseClient }`)", () => {
    // O caso da auditoria: com `SupabaseClient` de sessão o código compila, então
    // o `typecheck` não barra — a recusa tem de vir da procedência do nome.
    const cadeias = analisarHandler(`
      import type { SupabaseClient } from "@supabase/supabase-js";
      import type { McpToolDefinition } from "../types";

      export function monta() {
        type McpToolDefinition = {
          handler: (input: unknown, ctx: { supabase: SupabaseClient }) => Promise<void>;
        };
        const ferramenta: McpToolDefinition = {
          handler: async (_input, ctx) => {
            await ctx.supabase.from("coisas").select().eq("id", 1);
          },
        };
        return ferramenta;
      }
    `);
    expect(cadeias, "cliente de SESSÃO escondido atrás de sombra homônima foi aceito como admin").toHaveLength(0);
  });

  it("S6: NÃO aceita TYPE PARAMETER homônimo de função envolvente", () => {
    const cadeias = analisarHandler(`
      import type { McpToolDefinition } from "../types";

      export function monta<McpToolDefinition>(valor: McpToolDefinition) {
        const ferramenta: McpToolDefinition = {
          handler: async (_input, ctx) => {
            await ctx.supabase.from("coisas").select().eq("id", 1);
          },
        };
        void valor;
        return ferramenta;
      }
    `);
    expect(cadeias, "type parameter homônimo foi aceito como o contrato importado").toHaveLength(0);
  });

  it("S7: NÃO aceita `class`/`enum`/`namespace` homônimos em escopo interno", () => {
    // Todos declaram tipo — e todos sombreiam o import para o `tsc`.
    const fontes = [
      `class McpToolDefinition { handler = async (_input: unknown, ctx: any) => { await ctx.supabase.from("coisas").select().eq("id", 1); }; }`,
      `enum McpToolDefinition { Handler }`,
      `namespace McpToolDefinition { export const handler = 1; }`,
    ].map(
      (declaracao) => `
        import type { McpToolDefinition } from "../types";

        {
          ${declaracao}
          const ferramenta: McpToolDefinition = {
            handler: async (_input, ctx) => {
              await ctx.supabase.from("coisas").select().eq("id", 1);
            },
          };
          void ferramenta;
        }
      `,
    );

    for (const fonte of fontes) {
      expect(analisarHandler(fonte), "declaração de tipo homônima em escopo interno foi aceita").toHaveLength(0);
    }
  });

  /**
   * CAIXA do caminho. `mesmoModulo` normalizava a caixa sempre, o que trata
   * `../tests` e `../TYPES` como o mesmo arquivo — verdade no Windows, mentira no
   * Linux (o CI), onde são dois módulos. `process.platform` é lido a cada
   * comparação; os controles trocam o valor e restauram no mesmo passo.
   */
  const comPlataforma = <T>(plataforma: NodeJS.Platform, acao: () => T): T => {
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: plataforma, configurable: true, enumerable: true });
    try {
      return acao();
    } finally {
      if (original !== undefined) Object.defineProperty(process, "platform", original);
    }
  };

  const fonteComCaixa = (especificador: string): string => `
    import type { McpToolDefinition } from "${especificador}";

    export const ferramenta: McpToolDefinition = {
      handler: async (_input, ctx) => {
        await ctx.supabase.from("coisas").select().eq("id", 1);
      },
    };
  `;

  it("E1: a caixa EXATA do caminho é aceita em qualquer sistema", () => {
    expect(analisarHandler(fonteComCaixa("../types"))).toHaveLength(1);
    expect(analisarHandler(fonteComCaixa("@/lib/mcp/types"))).toHaveLength(1);
  });

  it("E2: caminho que difere SÓ na caixa segue o sistema de arquivos", () => {
    const variantes = ["../TYPES", "@/lib/mcp/TYPES"];

    for (const variante of variantes) {
      // Linux e macOS (volume case-sensitive por decisão conservadora): dois
      // arquivos diferentes — aceitar fundiria um segundo módulo com o contrato.
      expect(
        comPlataforma("linux", () => analisarHandler(fonteComCaixa(variante))),
        `no Linux "${variante}" foi aceito como o módulo do contrato`,
      ).toHaveLength(0);
      expect(
        comPlataforma("darwin", () => analisarHandler(fonteComCaixa(variante))),
        `no macOS "${variante}" foi aceito sem provar a configuração do volume`,
      ).toHaveLength(0);

      // Windows: o FS não distingue caixa — a comparação tem de acompanhar.
      expect(
        comPlataforma("win32", () => analisarHandler(fonteComCaixa(variante))),
        `no Windows "${variante}" deixou de ser reconhecido como o mesmo arquivo`,
      ).toHaveLength(1);
    }
  });
});
