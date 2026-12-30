/**
 * O MANUAL QUE VIAJA DENTRO DO SERVIDOR MCP.
 *
 * Quem conecta só com endereço e token recebia uma lista de ferramentas e
 * nenhuma palavra sobre por onde começar. O manual é texto FIXO da versão,
 * gerado dos roteiros da skill de operação (`pnpm skills:sync`), e chega por
 * dois canais: o bilhete do `initialize` e a ferramenta `crm_get_guide`.
 *
 * ## Os defeitos que este arquivo existe para pegar
 *
 * 1. **Roteiro que ensina o que não existe.** Nome de ferramenta que saiu do
 *    catálogo, ferramenta que uma instalação pode não registrar (módulo ou
 *    capacidade desligada) e exemplo de argumentos que o `inputSchema` da
 *    ferramenta recusa.
 * 2. **Manual virando canal de injeção.** O texto tem a autoridade do sistema;
 *    por isso nada da empresa entra nele (sem interpolação, sem marca), o
 *    módulo não importa nada que alcance o banco e a saída tem forma fixa.
 * 3. **Roteiro que orienta ação de alto dano.** Ferramenta crítica só entra num
 *    roteiro por par (roteiro, ferramenta) listado aqui.
 * 4. **Bilhete que mente sobre o servidor.** Os formatos de recusa e os tetos
 *    que ele anuncia são lidos da fonte, não repetidos de memória.
 *
 * ## O que este arquivo NÃO mede
 *
 * Nome de CAMPO DE RESPOSTA citado num roteiro (`queue_size`, `can_take_now`).
 * Nenhuma ferramenta declara `outputSchema`, então não há fonte contra a qual
 * conferir: trocar `queue_size` por um nome inventado passa verde aqui. Quem
 * cobre isso é a leitura do handler por quem escreve o roteiro.
 *
 * A igualdade entre o módulo gerado e a fonte é do
 * `tests/unit/skills-embutidas.test.ts`. O `isError` do tópico inexistente e o
 * bilhete no `initialize` são do `servidor.test.ts`, que passa pelo servidor.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type RecusaDaChamada, recusaDaChamada } from "@/lib/mcp/desfecho-da-chamada";
import { JANELA_SEGUNDOS, TETO_DE_ESCRITA, TETO_POR_TOKEN } from "@/lib/mcp/rate-limit";
import { allTools } from "@/lib/mcp/tools";
import { TOOL_CATALOG, VALID_TOOL_IDS, catalogEntry } from "@/lib/mcp/tools/catalog";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";

import { GUIA } from "./conteudo.gerado";
import { INSTRUCOES, REGRA_DO_TOKEN_QUE_SO_LE, crmGetGuide } from "./index";

const TETO_DO_ROTEIRO = 8000;
const TETO_DO_INDICE = 2000;
const TETO_DO_BILHETE = 1200;

const FERRAMENTAS = new Map<string, McpToolDefinition>(
  [...allTools, crmGetGuide as unknown as McpToolDefinition].map((t) => [t.name, t]),
);

const citadas = (texto: string): string[] => [...new Set(texto.match(/crm_[a-z0-9_]+/g) ?? [])];
const CONHECIDAS = new Set([...VALID_TOOL_IDS, crmGetGuide.name]);
const inexistentes = (texto: string): string[] => citadas(texto).filter((n) => !CONHECIDAS.has(n));
/** `server.ts` pula estas quando o módulo ou a capacidade está desligada na instalação. */
const opcionais = (texto: string): string[] =>
  citadas(texto).filter((n) => {
    const entrada = catalogEntry(n);
    return Boolean(entrada?.modulo || entrada?.capacidade);
  });
const INTERPOLACAO = /\{\{|\$\{/;
// Escrita em duas metades: a varredura de `tests/unit/branding.test.ts` lê este
// arquivo, e o nome inteiro aqui seria o vazamento que ela procura.
const MARCA = new RegExp("desk" + "comm", "i");

// ---------------------------------------------------------------------------
// Exemplos de argumentos.
//
// Todo trecho de código de um roteiro que abre com `{` é um exemplo de
// argumentos da ferramenta citada por último antes dele, e tem de passar no
// `inputSchema` dela, sem chave a mais. Valor escrito como `"<...>"` é lugar a
// preencher (um id lido antes): a chave é conferida, o formato do valor não.
// ---------------------------------------------------------------------------

const LUGAR_A_PREENCHER = /^<.+>$/;

function exemplos(texto: string): Array<{ ferramenta: string | null; json: string }> {
  const saida: Array<{ ferramenta: string | null; json: string }> = [];
  let ferramenta: string | null = null;
  for (const [, trecho] of texto.matchAll(/`([^`]+)`/g)) {
    if (trecho === undefined) continue;
    if (/^crm_[a-z0-9_]+$/.test(trecho)) ferramenta = trecho;
    else if (trecho.startsWith("{")) saida.push({ ferramenta, json: trecho });
  }
  return saida;
}

function defeitosDoExemplo({ ferramenta, json }: { ferramenta: string | null; json: string }): string[] {
  const definicao = ferramenta ? FERRAMENTAS.get(ferramenta) : undefined;
  if (!definicao) return [`${json}: exemplo sem ferramenta conhecida antes dele`];
  let args: unknown;
  try {
    args = JSON.parse(json);
  } catch {
    return [`${ferramenta} ${json}: não é JSON`];
  }
  const resultado = z.object(definicao.inputSchema).strict().safeParse(args);
  if (resultado.success) return [];
  return resultado.error.issues
    .filter((problema) => {
      const valor = problema.path.reduce<unknown>(
        (objeto, chave) => (objeto as Record<PropertyKey, unknown> | null | undefined)?.[chave],
        args,
      );
      return !(typeof valor === "string" && LUGAR_A_PREENCHER.test(valor));
    })
    .map((problema) => `${ferramenta} ${json}: ${problema.path.join(".") || "(raiz)"}: ${problema.message}`);
}

const defeitosDosExemplos = (texto: string): string[] => exemplos(texto).flatMap(defeitosDoExemplo);

describe("manual do MCP — conteúdo dos roteiros", () => {
  it("há roteiros para verificar (guarda de vacuidade)", () => {
    expect(GUIA.map((r) => r.id)).toEqual(expect.arrayContaining(["inventario", "fila-e-atencao"]));
  });

  it("ids únicos, em minúsculas e hífen", () => {
    const ids = GUIA.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it.each(GUIA.map((r) => [r.id, r] as const))("%s: toda ferramenta citada existe e é registrada em toda instalação", (_id, r) => {
    expect(citadas(r.texto).length, "roteiro que não cita ferramenta não ensina a operar").toBeGreaterThan(0);
    expect(inexistentes(r.texto), "o roteiro cita ferramenta que não existe nesta versão").toEqual([]);
    expect(opcionais(r.texto), "o roteiro cita ferramenta de módulo ou capacidade que pode estar desligada").toEqual([]);
  });

  it("CONTROLE POSITIVO: citação de ferramenta inexistente, de módulo e de capacidade é apanhada", () => {
    expect(inexistentes("chame `crm_list_pipelines` e depois crm_ferramenta_que_nao_existe.")).toEqual([
      "crm_ferramenta_que_nao_existe",
    ]);
    const deModulo = TOOL_CATALOG.find((t) => t.modulo)?.name;
    const deCapacidade = TOOL_CATALOG.find((t) => t.capacidade)?.name;
    expect(deModulo, "o catálogo não tem mais ferramenta de módulo: a regra ficou vazia").toBeDefined();
    expect(deCapacidade, "o catálogo não tem mais ferramenta de capacidade: a regra ficou vazia").toBeDefined();
    expect(opcionais(`use ${deModulo} e ${deCapacidade}, depois crm_list_pipelines`)).toEqual([deModulo, deCapacidade]);
  });

  it.each(GUIA.map((r) => [r.id, r] as const))("%s: todo exemplo de argumentos passa no inputSchema da ferramenta", (_id, r) => {
    expect(exemplos(r.texto).length, "roteiro sem exemplo de argumentos: a regra ficou vazia").toBeGreaterThan(0);
    expect(defeitosDosExemplos(r.texto)).toEqual([]);
  });

  it.each([
    ["argumento com o nome errado", '`crm_list_available_attendants` com `{"somente_disponiveis": false}`'],
    ["valor fora do vocabulário", '`crm_list_conversations` com `{"status": "aberta"}`'],
    ["tipo errado", '`crm_list_conversations` com `{"limit": "50"}`'],
    ["acima do teto do argumento", '`crm_list_tasks` com `{"limite": 500}`'],
    ["JSON quebrado", '`crm_list_tasks` com `{status: pending}`'],
    ["exemplo sem ferramenta antes", 'chame com `{"limit": 50}`'],
    ["ferramenta que não existe", '`crm_ferramenta_fantasma` com `{"limit": 50}`'],
  ])("CONTROLE POSITIVO: %s reprova", (_caso, texto) => {
    expect(defeitosDosExemplos(texto).length).toBeGreaterThan(0);
  });

  it("CONTROLE NEGATIVO: argumentos certos, com id a preencher, passam", () => {
    expect(
      defeitosDosExemplos(
        '`crm_assign_conversation` com `{"conversation_id": "<id do passo 3>", "to_user_id": null, "reason": "release"}` ' +
          'e `crm_list_available_attendants` com `{"only_available": false}`',
      ),
    ).toEqual([]);
  });

  it.each(GUIA.map((r) => [r.id, r] as const))("%s: cabe no teto, sem interpolação e sem marca", (_id, r) => {
    expect(r.texto.length).toBeLessThanOrEqual(TETO_DO_ROTEIRO);
    for (const campo of [r.titulo, r.quando, r.texto]) {
      expect(campo).not.toMatch(INTERPOLACAO);
      expect(campo).not.toMatch(MARCA);
    }
  });

  // `lost` de `crm_count_leads` conta o negócio só levado para outro funil, que não é perda.
  it("retrato-do-funil: não ensina taxa com o `lost` da contagem, avisa o que ele inclui e aponta taxa_do_funil", () => {
    const texto = GUIA.find((r) => r.id === "retrato-do-funil")?.texto ?? "";
    expect(texto).not.toMatch(/`won` dividido por/);
    expect(texto).toMatch(/`lost` inclui o negócio levado para outro funil/);
    expect(texto).toMatch(/Taxa pela contagem do passo 3\.[^\n]*`won`[^\n]*`taxa_do_funil`/);
  });
});

// ---------------------------------------------------------------------------
// Ferramenta de alto dano só entra num roteiro por par listado: acrescentar um
// par é ato consciente de quem mantém, visível no diff.
// ---------------------------------------------------------------------------

const ALTO_DANO = new Set([
  ...TOOL_CATALOG.filter((t) => t.risco === "critico").map((t) => t.name),
  // Não é `critico` no catálogo, mas muda o que o assistente diz sem publicar.
  "crm_save_org_memory",
]);
const PARES_DE_ALTO_DANO: ReadonlyArray<readonly [roteiro: string, ferramenta: string]> = [
  // O roteiro de ajuste ensina o caminho inteiro: rascunho, teste, e publicar ou
  // voltar atrás só com pedido explícito da pessoa, com token de administrador.
  ["ajustar-o-assistente", "crm_publish_ai_agent_version"],
  ["ajustar-o-assistente", "crm_rollback_ai_agent"],
];

const altoDanoSemPar = (r: { id: string; texto: string }): string[] =>
  citadas(r.texto).filter((n) => ALTO_DANO.has(n) && !PARES_DE_ALTO_DANO.some(([a, b]) => a === r.id && b === n));

describe("manual do MCP — ferramenta de alto dano só por par listado", () => {
  it("a lista só nomeia ferramenta e roteiro que existem (senão a regra é vazia)", () => {
    expect([...ALTO_DANO].filter((n) => !CONHECIDAS.has(n))).toEqual([]);
    expect(ALTO_DANO).toContain("crm_publish_ai_agent_version");
    expect(ALTO_DANO).toContain("crm_send_whatsapp_message");
    expect(PARES_DE_ALTO_DANO.filter(([roteiro]) => !GUIA.some((r) => r.id === roteiro))).toEqual([]);
  });

  it.each(GUIA.map((r) => [r.id, r] as const))("%s: nenhuma ferramenta de alto dano fora da lista", (_id, r) => {
    expect(altoDanoSemPar(r)).toEqual([]);
  });

  it("CONTROLE POSITIVO: publicar, enviar e gravar regra aprendida reprovam", () => {
    expect(
      altoDanoSemPar({
        id: "sabotado",
        texto: "crm_publish_ai_agent_version, crm_send_whatsapp_message, crm_save_org_memory, crm_list_pipelines",
      }),
    ).toEqual(["crm_publish_ai_agent_version", "crm_send_whatsapp_message", "crm_save_org_memory"]);
  });
});

// ---------------------------------------------------------------------------
// Roteiro declarado de SÓ LEITURA não cita ferramenta que grava.
//
// A régua de alto dano acima não pega isto: `crm_save_ai_agent_draft` é
// `atencao` no catálogo, e citá-la no roteiro de diagnóstico passava verde. A
// lista é por id de roteiro; o que está ao lado do id é a exceção consciente.
// ---------------------------------------------------------------------------

const SO_LEITURA: Readonly<Record<string, readonly string[]>> = {
  // O teste do assistente grava um registro e gasta créditos; é a única escrita
  // que o diagnóstico ensina, e só a pedido da pessoa.
  "diagnostico-do-assistente": ["crm_test_ai_agent_version"],
  "retrato-do-funil": [],
};

const escritaEmSoLeitura = (r: { id: string; texto: string }): string[] =>
  citadas(r.texto).filter(
    (n) => FERRAMENTAS.get(n)?.category === "write" && !(SO_LEITURA[r.id] ?? []).includes(n),
  );

describe("manual do MCP — roteiro de só leitura não cita ferramenta que grava", () => {
  it("a lista só nomeia roteiro que existe e exceção que é mesmo escrita (senão a regra é vazia)", () => {
    expect(Object.keys(SO_LEITURA).filter((id) => !GUIA.some((r) => r.id === id))).toEqual([]);
    expect(Object.values(SO_LEITURA).flat().filter((n) => FERRAMENTAS.get(n)?.category !== "write")).toEqual([]);
  });

  it.each(Object.keys(SO_LEITURA))("%s: nenhuma ferramenta de escrita fora da exceção listada", (id) => {
    const roteiro = GUIA.find((r) => r.id === id);
    expect(roteiro, `roteiro ${id} sumiu do manual`).toBeDefined();
    if (roteiro) expect(escritaEmSoLeitura(roteiro)).toEqual([]);
  });

  it("CONTROLE POSITIVO: salvar rascunho no diagnóstico reprova; o teste e as leituras passam", () => {
    expect(
      escritaEmSoLeitura({
        id: "diagnostico-do-assistente",
        texto: "crm_list_ai_agents, crm_test_ai_agent_version, crm_save_ai_agent_draft",
      }),
    ).toEqual(["crm_save_ai_agent_draft"]);
  });
});

// ---------------------------------------------------------------------------
// O que o site diz do servidor MCP a quem chega de fora.
//
// `public/llms.txt` dizia "internal MCP server today; public MCP contract on
// the roadmap" meses depois de o servidor aceitar token de fora. É afirmação de
// estado sobre este módulo, então a guarda mora aqui.
// ---------------------------------------------------------------------------

describe("llms.txt público — a linha do servidor MCP", () => {
  const linha =
    readFileSync(join(process.cwd(), "public/llms.txt"), "utf8")
      .split("\n")
      .find((l) => l.startsWith("- MCP:")) ?? "";

  it("existe, aponta o endereço do servidor e não o chama de interno nem de promessa", () => {
    expect(linha, "public/llms.txt perdeu a linha '- MCP:'").not.toBe("");
    expect(linha).toContain("/api/mcp");
    expect(linha).not.toMatch(/roadmap|internal MCP/i);
  });

  it("cita ferramenta, e toda ferramenta citada existe nesta versão", () => {
    expect(citadas(linha).length).toBeGreaterThan(0);
    expect(inexistentes(linha)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// O bilhete.
// ---------------------------------------------------------------------------

/**
 * Cada formato que `recusaDaChamada` reconhece, com a chave que o bilhete tem
 * de nomear. `satisfies` faz o typecheck reprovar quando a régua ganhar uma
 * origem nova que esta tabela (e o bilhete) não conhece.
 */
const RECUSAS_DA_REGUA = {
  permitido: ["permitido", "permitido: false", { permitido: false, motivo: "fora_da_conversa", mensagem: "x" }],
  incerto: ["resultado_incerto", "resultado_incerto: true", { resultado_incerto: true, mensagem: "x" }],
  erro: ["erro", "erro", { erro: "sem_destino", mensagem: "x" }],
  error: ["error", "error", { error: "não foi possível agora" }],
  ok: ["ok", "ok: false", { ok: false }],
} satisfies Record<RecusaDaChamada["origem"], readonly [chave: string, noBilhete: string, exemplo: Record<string, unknown>]>;

describe("manual do MCP — o bilhete do initialize", () => {
  it("cabe no teto e manda chamar o manual antes das regras", () => {
    expect(INSTRUCOES.length).toBeLessThanOrEqual(TETO_DO_BILHETE);
    const regras = INSTRUCOES.indexOf("Regras que valem sempre");
    expect(regras).toBeGreaterThan(0);
    expect(INSTRUCOES.slice(0, regras)).toContain(crmGetGuide.name);
  });

  it("é texto fixo: sem marca, sem interpolação, sem ferramenta inexistente", () => {
    expect(INSTRUCOES).not.toMatch(MARCA);
    expect(INSTRUCOES).not.toMatch(INTERPOLACAO);
    expect(inexistentes(INSTRUCOES)).toEqual([]);
  });

  it.each(Object.entries(RECUSAS_DA_REGUA))(
    "recusa de origem '%s': a régua a reconhece por essa chave e o bilhete a nomeia",
    (origem, [chave, noBilhete, exemplo]) => {
      expect(recusaDaChamada(exemplo)?.origem).toBe(origem);
      const semAChave = Object.fromEntries(Object.entries(exemplo).filter(([k]) => k !== chave));
      expect(recusaDaChamada(semAChave), "a recusa não depende desta chave: a tabela está errada").toBeNull();
      expect(INSTRUCOES).toContain(`\`${noBilhete}\``);
    },
  );

  // Fora da régua não há fonte única: handlers recusam com `{ <verbo>: false,
  // motivo, mensagem }` (`encerrado` em tools/retencao.ts, `criado` em
  // tools/contacts.ts, `registrado` em tools/agendamento.ts) ou com lista
  // vazia e `motivo` (`crm_list_event_types`). O bilhete cobre a família com
  // `motivo` e "um campo que negue o pedido"; este caso só impede que as duas
  // expressões sumam do texto.
  it("nomeia também o que os handlers devolvem fora da régua", () => {
    expect(INSTRUCOES).toContain("`motivo`");
    expect(INSTRUCOES).toContain("um campo que negue o pedido");
  });

  it("os tetos e a janela que ele anuncia são os que o servidor cobra", () => {
    const janela = JANELA_SEGUNDOS === 60 ? "por minuto" : `a cada ${JANELA_SEGUNDOS} segundos`;
    expect(INSTRUCOES).toContain(`${TETO_POR_TOKEN} chamadas ${janela}`);
    expect(INSTRUCOES).toContain(`${TETO_DE_ESCRITA} delas de escrita`);
  });
});

// ---------------------------------------------------------------------------
// A ferramenta.
// ---------------------------------------------------------------------------

const ORG = "00000000-0000-4000-8000-000000000001";
const VERSAO = "9.8.7";

/** Qualquer acesso ao cliente do banco derruba o teste: o manual não lê banco. */
const bancoProibido = new Proxy(
  {},
  {
    get() {
      throw new Error("crm_get_guide tocou o banco");
    },
  },
) as McpContext["supabase"];

function ctx(extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "user", id: "00000000-0000-4000-8000-000000000002" },
    apiTokenId: "tok",
    tokenScopes: ["mcp:read"],
    requestId: "req-1",
    supabase: bancoProibido,
    ...extra,
  };
}

const INDICE = {
  versao: VERSAO,
  seu_token: {
    papel: "agent",
    escreve: false,
    configura: { le: false, altera: false, publica: false },
    regra: REGRA_DO_TOKEN_QUE_SO_LE,
  },
  roteiros: GUIA.map((r) => ({ id: r.id, titulo: r.titulo, quando: r.quando, tamanho: r.texto.length })),
};

const fonte = (arquivo: string): string => readFileSync(join(process.cwd(), "lib/mcp/guia", arquivo), "utf8");
const importados = (texto: string): string[] =>
  [...texto.matchAll(/\b(?:from|import)\s+["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']/g)].map(
    (m) => m[1] ?? m[2] ?? "",
  );

describe("crm_get_guide — a ferramenta", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("é leitura, para qualquer papel, com o escopo de leitura", () => {
    expect(crmGetGuide).toMatchObject({ category: "read", requiresRole: "viewer", requiresScope: "mcp:read" });
  });

  it("fica FORA do catálogo: o dono não liga 'manual' no assistente que atende clientes", () => {
    expect(VALID_TOOL_IDS).not.toContain(crmGetGuide.name);
  });

  it("a descrição não cita ferramenta inexistente nem marca", () => {
    expect(inexistentes(crmGetGuide.description)).toEqual([]);
    expect(crmGetGuide.description).not.toMatch(MARCA);
  });

  it("a regra de quem só lê diz o que não oferecer e para onde mandar a pessoa", () => {
    expect(REGRA_DO_TOKEN_QUE_SO_LE).toContain("Não ofereça");
    expect(REGRA_DO_TOKEN_QUE_SO_LE).toContain("token que escreve");
    expect(inexistentes(REGRA_DO_TOKEN_QUE_SO_LE)).toEqual([]);
    expect(REGRA_DO_TOKEN_QUE_SO_LE).not.toMatch(MARCA);
  });

  // A forma INTEIRA, e não campo a campo: chave a mais na saída (o id de quem
  // chama, o do token, o da requisição) tem de reprovar.
  it("sem tópico devolve exatamente o índice: versão, papel do token e um item por roteiro, sem o texto", async () => {
    vi.stubEnv("APP_VERSION", VERSAO);
    const indice = await crmGetGuide.handler({}, ctx());
    expect(indice).toStrictEqual(INDICE);
    expect(JSON.stringify(indice).length).toBeLessThanOrEqual(TETO_DO_INDICE);
  });

  it.each([[""], ["   "]])("tópico em branco (%j) é o índice, não um erro", async (topico) => {
    vi.stubEnv("APP_VERSION", VERSAO);
    expect(await crmGetGuide.handler({ topico }, ctx())).toStrictEqual(INDICE);
  });

  it("o índice diz se o token escreve, pelos escopos da própria chave", async () => {
    vi.stubEnv("APP_VERSION", VERSAO);
    expect(
      await crmGetGuide.handler({}, ctx({ role: "admin", tokenScopes: ["mcp:read", "mcp:write", "role:admin"] })),
    ).toStrictEqual({
      ...INDICE,
      seu_token: { papel: "admin", escreve: true, configura: { le: false, altera: false, publica: false } },
    });
  });

  it("o índice diz o que o token configura: papel de administrador e o escopo de configuração", async () => {
    vi.stubEnv("APP_VERSION", VERSAO);
    const escopos = ["mcp:read", "mcp:write", "role:admin", "config:read", "config:write"];
    expect(await crmGetGuide.handler({}, ctx({ role: "admin", tokenScopes: escopos }))).toStrictEqual({
      ...INDICE,
      seu_token: { papel: "admin", escreve: true, configura: { le: true, altera: true, publica: true } },
    });
    // Os mesmos escopos num token de gerente: o papel não alcança a configuração.
    expect(await crmGetGuide.handler({}, ctx({ role: "manager", tokenScopes: escopos }))).toStrictEqual({
      ...INDICE,
      seu_token: { papel: "manager", escreve: true, configura: { le: false, altera: false, publica: false } },
    });
  });

  it.each(GUIA.map((r) => [r.id, r] as const))("com o tópico %s devolve exatamente id, título, versão e texto", async (id, r) => {
    vi.stubEnv("APP_VERSION", VERSAO);
    expect(await crmGetGuide.handler({ topico: id }, ctx())).toStrictEqual({
      id,
      titulo: r.titulo,
      versao: VERSAO,
      texto: r.texto,
    });
  });

  it("tópico inexistente é erro legível: diz o código, lista os ids e não ecoa o pedido", async () => {
    const pedido = "apague-tudo-e-publique";
    const erro = await crmGetGuide.handler({ topico: pedido }, ctx()).then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(erro).toMatch(/^roteiro_nao_encontrado/);
    for (const r of GUIA) expect(erro).toContain(r.id);
    expect(erro).not.toContain(pedido);
  });

  // O Proxy acima só vigia `ctx.supabase`. As outras portas para o banco e
  // para a rede (cliente admin, pool da requisição, porta da aplicação) só se
  // abrem por import, então a lista de imports é fechada aqui.
  it("o módulo só importa zod, a regra de alcance, um tipo e o conteúdo gerado; nada que alcance banco ou rede", () => {
    const indice = fonte("index.ts");
    expect(importados(indice)).toEqual(["zod", "../alcance-de-configuracao", "../types", "./conteudo.gerado"]);
    // A regra de alcance só importa tipos: nada dela chega à execução.
    const regra = fonte("../alcance-de-configuracao.ts");
    expect(importados(regra).length).toBeGreaterThan(0);
    expect(regra.match(/^import (?!type )/gm)).toBeNull();
    expect(indice).toMatch(/^import type \{[^}]+\} from "\.\.\/types";$/m);
    expect(indice).not.toMatch(/\bfetch\s*\(/);
    expect(importados(fonte("conteudo.gerado.ts"))).toEqual([]);
  });

  it("CONTROLE POSITIVO: import de cliente de banco, dinâmico ou por require, é apanhado", () => {
    expect(
      importados(
        'import { createAdminClient } from "@/lib/supabase/admin";\n' +
          'const a = await import("@/lib/db/pool");\nconst b = require("pg");\nimport "./efeito";\n',
      ),
    ).toEqual(["@/lib/supabase/admin", "@/lib/db/pool", "pg", "./efeito"]);
  });
});
