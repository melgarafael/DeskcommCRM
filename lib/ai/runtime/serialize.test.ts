import { describe, expect, it } from "vitest";

import { getToolByName } from "@/lib/mcp/tools";

import { serializeSteps } from "./serialize";

/** O MESMO resolvedor que `agent.ts` passa: o catálogo real, não uma cópia das redações. */
const redacaoDe = (nome: string) => getToolByName(nome)?.redigirParaAuditoria;

const SENTINELA = "__SENTINELA_WOOCOMMERCE_42__";

describe("serializeSteps — regra de escopo da D8 (receitas do banco externo)", () => {
  it("o rastro de crm_consultar_receita NÃO contém nenhum valor de linha nem valor de busca (sentinela)", () => {
    const steps = [
      {
        stepNumber: 1,
        toolCalls: [
          {
            toolName: "crm_consultar_receita",
            input: { acao: "executar", instancia_id: "inst-1", busca: { busca: SENTINELA, preco_max: 100 } },
          },
        ],
        toolResults: [
          {
            toolName: "crm_consultar_receita",
            output: {
              instancia: { id: "inst-1", receita: "woocommerce-produtos", rotulo: "Produtos" },
              colunas: ["id", "titulo", "preco"],
              linhas: [
                { id: "1", titulo: `Camisa ${SENTINELA}`, preco: 49.9 },
                { id: "2", titulo: "Calça", preco: 89.9 },
              ],
              linhas_devolvidas: 2,
              truncado: false,
            },
          },
        ],
      },
    ];

    const serializado = serializeSteps(steps, redacaoDe);
    const json = JSON.stringify(serializado);

    // O valor sentinela da linha NÃO pode aparecer no rastro.
    expect(json).not.toContain(SENTINELA);
    expect(json).not.toContain("Camisa");
    expect(json).not.toContain("49.9");

    // Os argumentos guardam só o NOME da chave de busca, nunca o valor.
    expect(json).toContain("busca");
    expect(json).not.toContain(SENTINELA); // o valor da busca também não entra

    // Mas o resumo (contagem, colunas, truncado) SIM aparece.
    expect(json).toContain("linhas_devolvidas");
    expect(json).toContain("2");
    expect(json).toContain("colunas");
    expect(json).toContain("id");
    expect(json).toContain("titulo");
    expect(json).toContain("itens resumidos pelo rastro");
  });

  it("tool sem redação de auditoria segue com args e resultado no rastro (controle)", () => {
    const steps = [
      {
        stepNumber: 1,
        toolCalls: [{ toolName: "crm_search_products", input: { termo: "camiseta azul" } }],
        toolResults: [
          {
            toolName: "crm_search_products",
            output: { produtos: [{ id: "1", nome: "Camiseta Azul", preco_cents: 4990 }] },
          },
        ],
      },
    ];

    // `lib/operacao/regras.ts` lê `args.termo` e `result.produtos` desta tool no rastro.
    expect(serializeSteps(steps, redacaoDe)[0]!.tool_calls[0]).toEqual({
      tool_name: "crm_search_products",
      args: { termo: "camiseta azul" },
      result: { produtos: [{ id: "1", nome: "Camiseta Azul", preco_cents: 4990 }] },
    });
  });
});

/** O que a paciente contou na conversa e o que o sistema da clínica devolveu sobre ela. */
const NOME = "Joana Sentinela Paciente";
const NASCIMENTO = "1987-03-14";
const CELULAR = "11987650042";
const EMAIL = "joana.sentinela@example.test";
const CPF = "52998224725";
const MAE = "Maria Sentinela Mae";
const SENTINELAS = [NOME, NASCIMENTO, CELULAR, EMAIL, CPF, MAE, "Joana", "1987", "98765"];

function rastroDe(toolName: string, input: unknown, output: unknown): string {
  return JSON.stringify(
    serializeSteps([{ stepNumber: 1, toolCalls: [{ toolName, input }], toolResults: [{ toolName, output }] }], redacaoDe),
  );
}

describe("serializeSteps — o rastro guarda dos argumentos, no máximo, o que a auditoria guarda", () => {
  it.each([
    "crm_feegow_consultar_buscar_paciente",
    "crm_feegow_consultar_cadastro_paciente",
    "crm_feegow_marcar_consulta",
  ])("%s (Feegow): nem args nem resultado levam dado da paciente", (toolName) => {
    expect(redacaoDe(toolName)).toBeTypeOf("function");
    const json = rastroDe(
      toolName,
      { nascimento: NASCIMENTO, cpf_paciente: CPF, novo_paciente: { nome: NOME, cpf: CPF, celular: CELULAR, email: EMAIL } },
      {
        paciente: { id: 4242, nome: NOME, nascimento: NASCIMENTO, celular: CELULAR, email: EMAIL, mae: MAE },
        consultas: [{ data: "2027-01-10", profissional: "Dra. Sentinela" }],
        ok: true,
      },
    );
    for (const s of SENTINELAS) expect(json).not.toContain(s);
    expect(json).not.toContain("4242");
    // A forma fica: o desfecho, as chaves e quantos itens vieram.
    const chamada = JSON.parse(json)[0].tool_calls[0];
    expect(chamada.args).toEqual({});
    expect(chamada.result).toEqual({ paciente: "[objeto]", consultas: "[1 itens resumidos pelo rastro]", ok: true });
  });

  it("Amigo: args guardam só os nomes dos campos, e o resultado só a forma", () => {
    const toolName = "crm_amigo_patient_create";
    expect(redacaoDe(toolName)).toBeTypeOf("function");
    const json = rastroDe(
      toolName,
      { name: NOME, cpf: CPF, email: EMAIL, contact_cellphone: CELULAR, mother_name: MAE, birth_date: NASCIMENTO },
      { data: { id: 77, name: NOME, birth_date: NASCIMENTO, email: EMAIL }, status: "success", aviso: "x" },
    );
    for (const s of SENTINELAS) expect(json).not.toContain(s);
    const chamada = JSON.parse(json)[0].tool_calls[0];
    expect(chamada.args).toEqual({
      campos: ["birth_date", "contact_cellphone", "cpf", "email", "mother_name", "name"],
    });
    expect(chamada.result).toEqual({ data: "[objeto]", status: "[texto]", aviso: "[texto]" });
  });

  it("recusa: o código do erro atravessa; a mensagem, que pode citar a paciente, não", () => {
    const json = rastroDe(
      "crm_feegow_consultar_cadastro_paciente",
      { nascimento: NASCIMENTO },
      { error: "feegow_cadastro_nao_identificado", mensagem: `Não achei ${NOME}` },
    );
    expect(json).not.toContain(NOME);
    expect(JSON.parse(json)[0].tool_calls[0].result).toEqual({
      error: "feegow_cadastro_nao_identificado",
      mensagem: "[texto]",
    });
  });
});
