import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { ONDE_ABRE } from "@/components/trabalhadores/feito";
import * as rotulos from "@/components/trabalhadores/rotulos";
import { triggerConfigSchema } from "@/lib/followup/api-schemas";
import { PUBLISH_ERROR_CODES } from "@/lib/followup/validate-publish";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import {
  CAUSAS_DA_FALHA,
  EVENTOS_DE_ROTINA,
  MOTIVOS_DE_ENCERRAMENTO,
  MOTIVOS_DE_ESPERA,
  TIPOS_DE_ALVO,
} from "@/lib/trabalhadores/contratos";
import { DEFINICAO, RESSALVA } from "@/lib/trabalhadores/metricas/definicoes";
import { listarModelos } from "@/lib/trabalhadores/modelos";
import { camposDosItens, motivosDoServidor, recusasDoArquivo, recusasDoSistema } from "./helpers/codigos-das-operacoes";
import { DE_OUTRAS_PARTES } from "./helpers/codigos-do-servidor";
import { motivosDoBanco } from "./helpers/motivos-do-banco";

const {
  MOTIVO,
  motivoConhecido,
  consequenciaConhecida,
  vereditoConhecido,
  esperaConhecida,
  campoConhecido,
  alvoConhecido,
} = rotulos;

const lerPasta = (pasta: string): string =>
  readdirSync(pasta, { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile() && f.name.endsWith(".ts") && !f.name.includes(".test."))
    .map((f) => readFileSync(join(f.parentPath, f.name), "utf8"))
    .join("\n");
const achar = (fonte: string, regra: RegExp) => [...new Set([...fonte.matchAll(regra)].map((m) => m[1]!))];

const mudancas = lerPasta("lib/trabalhadores/operacoes") + lerPasta("lib/trabalhadores/propostas");
const ensaio = lerPasta("lib/trabalhadores/ensaio");
const servidor = lerPasta("lib/trabalhadores") + lerPasta("app/api/v1/trabalhadores");

/** O que as operações citam e que nunca chega à tela: tabelas, ações de automação e códigos comparados por dentro. */
const INTERNOS = [
  "ai_agent", "ai_agents", "ai_agent_versions", "calendar_event_types", "campaign_suppressions", "crm_lead", "crm_leads", "crm_stages", "crm_tasks",
  "channel_sessions", "message_templates", "meta_templates",
  "followup_flow_pointer", "followup_flow_pointers", "followup_flow_versions", "org_memory_entries", "contact_id", "recipient_address_hash",
  "add_tag", "remove_tag", "apply_task_plan", "archive_conversation", "assign_owner", "create_task", "define_sector", "set_lead_date_field", "move_lead",
  "archived_at", "sem_numero", "crm_pipelines", "pointer_id", "draft_graph", "trigger_config", "handoff_policy",
  // Estado dos modelos da sequência: a tela tem uma frase inteira para ele, não um nome.
  "sem_registro",
];
/** Cada texto com cara de código, em qualquer posição: escolha por condição, lista, argumento ou retorno. Fora o que vai a um método ou só se compara. */
function codigosDasOperacoes(): string[] {
  const achados = new Set<string>();
  const pasta = "lib/trabalhadores/operacoes";
  for (const nome of readdirSync(pasta).filter((f) => f.endsWith(".ts") && !f.includes(".test."))) {
    const andar = (n: ts.Node): void => {
      if (ts.isImportDeclaration(n) || ts.isTypeNode(n)) return;
      if (ts.isStringLiteralLike(n) && /^[a-z]+(_[a-z]+)+$/.test(n.text)) {
        const pai = n.parent;
        const deMetodo = ts.isCallExpression(pai) && ts.isPropertyAccessExpression(pai.expression);
        const comparado = ts.isBinaryExpression(pai) && pai.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken && pai.operatorToken.kind !== ts.SyntaxKind.BarBarToken;
        if (!deMetodo && !comparado) achados.add(n.text);
      }
      ts.forEachChild(n, andar);
    };
    andar(ts.createSourceFile(nome, readFileSync(join(pasta, nome), "utf8"), ts.ScriptTarget.Latest, true));
  }
  return [...achados];
}

describe("código do servidor vira frase", () => {
  it("todo código que as operações escrevem tem nome, esteja onde estiver no código", () => {
    const { CONSEQUENCIA, CAMPO, ALVO, EFEITO, ACAO_DO_ITEM } = rotulos;
    const codigos = codigosDasOperacoes();
    // Um de cada posição que a busca por `codigo: "..."` não via.
    for (const c of ["cria_cobranca_mensal", "encerra_cobranca_mensal", "sequencia_move_o_negocio", "regra_de_etapa_parada", "pediu_para_nao_receber"]) {
      expect(codigos).toContain(c);
    }
    const nomes = [MOTIVO, rotulos.RECUSA_DO_MODELO, CONSEQUENCIA, CAMPO, ALVO, EFEITO, ACAO_DO_ITEM, rotulos.VALOR_DO_CAMPO.kind!];
    expect(codigos.filter((c) => !INTERNOS.includes(c) && !nomes.some((n) => Object.hasOwn(n, c)))).toEqual([]);
  });

  it("todo campo que uma operação põe no antes ou no depois de um item tem nome", () => {
    const campos = camposDosItens();
    // Um de cada jeito de escrever: tipo, retorno de função, constante, padrão espalhado e atribuição.
    expect(campos).toEqual(expect.arrayContaining(["valor_cents", "dia_do_mes", "ate", "cobranca_mensal", "nota", "respondeu_em", "capacity", "etapa_da_planta", "vaga"]));
    expect(campos.filter((c) => !Object.hasOwn(rotulos.CAMPO, c))).toEqual([]);
  });

  it("todo motivo que o servidor escreve tem frase, também o de uma palavra só", () => {
    const motivos = motivosDoServidor();
    // Um de cada jeito de escrever: devolvido, por condição, no tipo, na lista `[situacao, motivo]` e passado a outra função.
    expect(motivos).toEqual(
      expect.arrayContaining([
        "encerrado", "respondeu", "outro_funil", "sem_contato", "sem_agente_na_sequencia", "proposta_vencida", "nao_aconteceu",
        "conferencia_falhou", "ficou_pela_metade", "nada_encontrado", "trabalhador_indisponivel", "fora_da_amostra",
      ]),
    );
    // De quem saiu da conta: vai só para o registro de auditoria.
    const soAuditoria = ["outra_entrada", "perdeu_o_acesso"];
    // A recusa de um modelo de mensagem tem tabela própria.
    expect(motivos.filter((c) => !soAuditoria.includes(c) && !Object.hasOwn(MOTIVO, c) && !Object.hasOwn(rotulos.RECUSA_DO_MODELO, c))).toEqual([]);
  });

  it("todo motivo que o banco grava numa tarefa, execução, item, rotina ou acontecimento tem frase", () => {
    const { gravados, recusasDaRotina } = motivosDoBanco();
    // Um de cada jeito de escrever: argumento, atribuição, `case`, objeto e lista da coluna.
    expect(gravados).toEqual(
      expect.arrayContaining(["sem_confirmacao", "proposta_vencida", "texto_redigido", "horario_perdido", "disparo_repetido", "alvo_fora", "espera_outra_tarefa", "teto_de_acessos"]),
    );
    expect(gravados.filter((c) => !Object.hasOwn(MOTIVO, c))).toEqual([]);
    // Um de cada distância: a própria função, a que ela chama e o gatilho da tabela.
    expect(recusasDaRotina).toEqual(expect.arrayContaining(["limite_de_alvos", "sem_trabalhador", "conta_de_outra_pessoa", "referencia_de_outra_empresa"]));
    const naoDaRotina = [
      // Só de quem cria a tarefa dentro de outra, a partir de um achado ou esperando outra: a rotina não passa nada disso.
      "tarefa_encerrada", "execucao_encerrada", "fora_do_alcance_da_mae", "profundidade_maxima", "filhas_demais", "ferramenta_fora_da_mae",
      "autonomia_maior_que_a_da_mae", "verba_obrigatoria", "verba_maior_que_a_da_mae", "mandato_so_da_pessoa", "achado_redigido",
      "dependencia_inexistente", "dependencia_em_ciclo",
      // O período sai pronto da própria rotina, e a tarefa acabou de nascer.
      "periodo_invalido", "tarefa_inexistente", "tarefa_redigida",
      // Sem rotina não há disparo onde gravar.
      "rotina_inexistente",
    ];
    expect(recusasDaRotina.filter((c) => !naoDaRotina.includes(c) && !Object.hasOwn(MOTIVO, c))).toEqual([]);
  });

  it("recusa que vem de outra parte do sistema também tem frase", () => {
    const { codigos: recusas, semOrigem } = recusasDoSistema();
    expect(recusas).toEqual(expect.arrayContaining(["not_found", "conflict", "state_conflict", "unprocessable_entity", "flow_not_active"]));
    // Código que chega por variável: do que a função devolveu, por constante, por condição e por lista conferida.
    expect(recusas).toEqual(
      expect.arrayContaining(["required_fields_missing", "reabertura_cria_novo", "copia_aberta_no_funil", "service_channel_not_found", "agent_archived", "channel_session_offline"]),
    );
    expect(semOrigem).toEqual([]);
    // De funções que nenhuma operação chama: listar, criar e reabrir negócio.
    const deOutrasFuncoes = ["invalid_cursor", "validation_error", "stage_pipeline_mismatch", "module_disabled", "reabertura_lead_aberto", "pipeline_without_initial_stage"];
    expect(recusas.filter((c) => !deOutrasFuncoes.includes(c) && !Object.hasOwn(MOTIVO, c))).toEqual([]);
  });

  it("recusa com código de origem desconhecida é acusada, não pulada", () => {
    const ler = (texto: string) => recusasDoArquivo(ts.createSourceFile("lib/exemplo.ts", texto, ts.ScriptTarget.Latest, true));
    expect(ler("function f(veio) { throw new ApiError(422, veio.codigo); }").semOrigem).toHaveLength(1);
    expect(ler("function f(codigo) { return { ok: false, codigo }; }").semOrigem).toHaveLength(1);
    expect(ler('const C = "um_codigo"; throw new ApiError(409, C);')).toEqual({ codigos: ["um_codigo"], semOrigem: [] });
    expect(ler('throw new FalhaExplicada(409, "x_novo");').codigos).toEqual(["x_novo"]);
    expect(ler('return { ok: false as const, code: "x_novo" };').codigos).toEqual(["x_novo"]);
    expect(ler('const negar = (s, c) => new ApiError(s, c); throw negar(422, "x_novo");').semOrigem).toHaveLength(1);
    expect(ler('let c = "a_velho"; if (q) c = "x_novo"; throw new ApiError(422, c);').semOrigem).toHaveLength(1);
  });

  it("todo tipo de coisa que uma operação cria ou muda tem onde abrir", () => {
    const fontes = readdirSync("lib/trabalhadores/operacoes").filter((f) => f.endsWith(".ts") && !f.includes(".test."))
      .map((f) => readFileSync(`lib/trabalhadores/operacoes/${f}`, "utf8")).join("\n");
    const tipos = achar(fontes, /alvo_tipo: "([a-z_]+)"/g);
    expect(tipos).toEqual(expect.arrayContaining(["funil", "tarefa_humana", "inscricao"]));
    expect(tipos.filter((x) => !Object.hasOwn(ONDE_ABRE, x))).toEqual([]);
  });

  it("todo começo de retorno tem consequência, e toda recusa de quem confere o agente e o retorno tem motivo", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a definição interna do zod não tem tipo comum
    const comecos = (function achatar(e: any): string[] {
      const def = e._zod.def;
      if (def.options) return def.options.flatMap(achatar);
      if (def.innerType ?? def.in) return achatar(def.innerType ?? def.in);
      const kind = def.shape?.kind?._zod.def;
      return kind ? (kind.values ?? Object.values(kind.entries)) : [];
    })(triggerConfigSchema);
    expect(comecos).toContain("payment_link_sent");
    expect(comecos.filter((k) => k !== "manual" && !Object.hasOwn(rotulos.CONSEQUENCIA, `gatilho_${k}`))).toEqual([]);

    const ler = (arquivo: string) => readFileSync(arquivo, "utf8");
    const recusas = [
      ...PUBLISH_ERROR_CODES,
      ...achar(ler("lib/followup/publicar-fluxo.ts"), /recusa\(\s*422,\s*"([a-z_]+)"/g),
      ...achar(ler("lib/ai/agents/editar-prompt.ts"), /motivo: "([a-z_]+)"/g),
      ...achar(ler("lib/ai/agents/configuracao-do-rascunho.ts"), /motivo: "([a-z_]+)"/g),
      ...achar(ler("lib/ai/agents/escopo.ts"), /\? "([a-z_]+)" : "validation_failed"/g),
      ...achar(ler("lib/leads/motivo-da-perda.ts"), /codigo: "([a-z_]+)"/g),
    ];
    expect(recusas).toEqual(expect.arrayContaining(["provedor_desligado", "trecho_repetido", "ferramentas_demais", "trigger_stage_archived", "lost_reason_invalid"]));
    expect(recusas.filter((c) => !Object.hasOwn(MOTIVO, c))).toEqual([]);
  });

  it("todo motivo de tarefa, espera, item e rotina tem texto próprio", () => {
    const codigos = [
      ...MOTIVOS_DE_ENCERRAMENTO,
      ...CAUSAS_DA_FALHA,
      ...achar(mudancas, /motivo: "([a-z_]+)"/g),
      ...achar(mudancas, /pulado\("([a-z_]+)"/g),
      // Motivo escolhido por condição, sem a palavra `motivo` ao lado.
      ...achar(mudancas, /\? "([a-z]+(?:_[a-z]+)+)" : null/g),
    ];
    expect(codigos.length).toBeGreaterThan(40);
    expect(codigos.filter((c) => !Object.hasOwn(MOTIVO, c))).toEqual([]);
  });

  it("quem espera na fila lê quando a tarefa começa", () => {
    for (const c of [...MOTIVOS_DE_ESPERA, "teto_de_acessos"]) expect(Object.hasOwn(rotulos.ESPERA, c), c).toBe(true);
    expect(esperaConhecida("conta_de_outra_pessoa")).toContain("conta de outra pessoa");
  });

  it("todo código de consequência e de impedimento tem texto", () => {
    const semTexto = achar(mudancas, /codigo: "([a-z_]+)"/g).filter(
      (c) =>
        !Object.hasOwn(rotulos.CONSEQUENCIA, c) && !Object.hasOwn(MOTIVO, c) && !Object.hasOwn(rotulos.CAMPO, c),
    );
    expect(semTexto).toEqual([]);
  });

  it("todo veredito do teste, tipo de item e acontecimento de rotina tem texto", () => {
    const porques = achar(ensaio, /motivo: "([a-z_]+)"/g);
    expect(porques.length).toBeGreaterThan(5);
    expect([...porques, ...DE_OUTRAS_PARTES.vereditos].filter((c) => !Object.hasOwn(rotulos.PORQUE_DO_VEREDITO, c))).toEqual([]);
    expect(TIPOS_DE_ALVO.filter((c) => !Object.hasOwn(rotulos.ALVO, c))).toEqual([]);
    expect(EVENTOS_DE_ROTINA.filter((c) => !Object.hasOwn(rotulos.EVENTO_DE_ROTINA, c))).toEqual([]);
  });

  it("código que a tela ainda não conhece nunca aparece cru", () => {
    for (const traduz of [motivoConhecido, consequenciaConhecida, vereditoConhecido, esperaConhecida, campoConhecido, alvoConhecido]) {
      for (const c of ["codigo_do_futuro", "constructor"]) expect(traduz(c)).not.toContain(c);
    }
    expect(motivoConhecido(null)).toBe("Motivo não informado.");
  });
});

describe("toda frase que chega à tela existe em espanhol", () => {
  const tabelas = Object.values(rotulos)
    .filter((v) => typeof v === "object")
    .flatMap((v) => Object.values(v as Record<string, unknown>))
    // Rótulo começa com maiúscula; o que não começa é nome de cor de etiqueta.
    .filter((v): v is string => typeof v === "string" && /^[A-ZÀ-Ú]/.test(v));
  const modelos: string[] = [];
  listarModelos((texto) => (modelos.push(texto), texto));
  const frases = {
    "tabelas da tela": tabelas,
    "modelos prontos e o que cada função pode fazer": [
      ...modelos,
      ...achar(readFileSync("lib/trabalhadores/perfis.ts", "utf8"), /^ {2}\w+: "([^"]+)",$/gm),
    ],
    "recusas do servidor": [
      ...achar(servidor, /\[4\d\d,\s*"([^"]+)"/g),
      ...achar(servidor, /new RecusaDaAnalise\(\s*"[a-z_]+",\s*"([^"]+)"/g),
      ...achar(servidor, /\bt\("([^"]+)"\)/g),
      ...DE_OUTRAS_PARTES.frases,
    ],
    "definições e ressalvas dos números": [
      ...Object.values(DEFINICAO).map((d) => d.texto),
      ...Object.values(RESSALVA),
      // Trocadas no código, mas a medição antiga guarda a frase pronta.
      "Parte do grupo saiu do cadastro antes da medição.",
      "Não foi possível calcular este número depois da mudança.",
    ],
  };
  it.each(Object.entries(frases))("%s", (_, lista) => {
    expect(lista.length).toBeGreaterThan(10);
    expect([...new Set(lista)].filter((f) => !(DICIONARIO as Record<string, { es?: string }>)[f]?.es)).toEqual([]);
  });
});
