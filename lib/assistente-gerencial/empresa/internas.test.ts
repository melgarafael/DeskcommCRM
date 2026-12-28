// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { grafoDoRoteiro, trocarPergunta } from "./roteiros-e-habilidades";
import { conferirOrigem } from "./internas";
import { tarefasNativas } from "./operacoes-schema";
import { operacoesDaEmpresa } from "./acesso-operacoes";
import { valorDaComanda } from "./internas-schema";
import { mapearChecklist } from "@/lib/followup/atendimento";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("../preparar-plano", () => ({ Impedimento: class extends Error {}, mudou: "mudou" }));
describe("Operações da conta", () => {
  const q = {
    acao: "entrar_na_espera" as const,
    contato: "Maria",
    servico: "Retorno",
    confirmacao: "Ela autorizou avisos de vaga",
  };
  it("confere a declaração de consentimento sem tratar ausência de reserva como recusa", () => {
    expect(() =>
      conferirOrigem(q, "Maria, Retorno. Ela autorizou avisos de vaga, sem reservar.", 1),
    ).not.toThrow();
  });
  it.each([
    "Maria, Retorno. Ela não autorizou avisos de vaga",
    "Maria Retorno",
    "Maria Retorno. Ela autorizou avisos de vaga mas revogou",
    "Joana Retorno. Ela autorizou avisos de vaga",
    "Maria Retorno. Ela autorizou avisos de vaga?",
  ])("recusa uma autorização insuficiente %s", (texto) =>
    expect(() => conferirOrigem(q, texto, 1)).toThrow(),
  );
  it("usa a mesma lista de permissões na descoberta", () => {
    const telas = new Set([
      "/app/comandas",
      "/app/ai/skills",
      "/app/ouvidoria",
      "/app/agenda/lista-de-espera",
      "/app/honorarios",
    ]);
    expect(operacoesDaEmpresa(telas, "manager")).toEqual([]);
    telas.add("/app/contacts");
    telas.add("/app/kanban");
    const a = operacoesDaEmpresa(telas, "manager").map((o) => o.acao);
    expect(a).toContain("abrir_comanda");
    expect(a).toContain("sair_da_espera");
    expect(a).toContain("parcelas_de_honorarios");
    expect(a).not.toContain("editar_habilidade");
    expect(a).not.toContain("situacao_da_ouvidoria");
    expect(operacoesDaEmpresa(telas, "admin").map((o) => o.acao)).toContain("editar_habilidade");
  });
  it("o motor lê a ordem das perguntas e a última ligação encerra sem ativar nada", () => {
    const grafo = grafoDoRoteiro({
      acao: "roteiro_de_atendimento",
      nome: "Cadastro",
      perguntas: ["Qual é a cor?", "Qual é o modelo?"],
    });
    expect(mapearChecklist(grafo).ok).toBe(true);
    expect(grafo.nodes.map((n) => n.type)).toEqual(["trigger", "collect", "collect", "end"]);
    expect(grafo.edges.map((e) => e.target)).toEqual(grafo.nodes.slice(1).map((n) => n.id));
  });
  it("soma em centavos e recusa ordens não suportadas", () => {
    const itens = [
      { descricao: "Kit", quantidade: 2, unitario_centavos: 12050 },
      { descricao: "Capa", quantidade: 3, unitario_centavos: 2000 },
    ];
    expect(valorDaComanda(itens)).toBe(30100);
    const cmd = { acao: "abrir_comanda", moeda: "BRL", contato: "Laura", itens };
    expect(tarefasNativas.safeParse(cmd).success).toBe(true);
    for (const extra of [
      { cobrar: true },
      { contato_id: "alheio" },
      { itens: [] },
      { itens: [{ ...itens[0], quantidade: 999, unitario_centavos: 1e8 }] },
    ])
      expect(tarefasNativas.safeParse({ ...cmd, ...extra }).success).toBe(false);
  });
  it("valida datas, nomes, opções de controle e a instrução literal", () => {
    const p = { valor_centavos: 500, vencimento: "2028-02-14" };
    for (const entrada of [
      { acao: "parcelas_de_honorarios", negocio: "Oficina", moeda: "BRL", parcelas: [p, p] },
      {
        acao: "etiqueta_em_lote",
        etiqueta: "vip",
        operacao: "adicionar",
        contatos: ["Casa", "casa"],
      },
      {
        acao: "situacao_da_ouvidoria",
        protocolo: "OUV-20261212-ABCDEF42",
        situacao: "concluida",
        texto: "privado",
      },
      { acao: "horarios_do_hotel", hotel: "Pousada", entrada: "25:00", saida: "11:00" },
    ])
      expect(tarefasNativas.safeParse(entrada).success).toBe(false);
    expect(() =>
      conferirOrigem(
        { acao: "editar_habilidade", nome: "manual", instrucao: "texto inventado" },
        "Ajuste manual",
        1,
      ),
    ).toThrow();
  });
});

it("preserva posições, condições e outras perguntas. Recusa alvo ambíguo ou campos de outra versão", () => {
  const q = {
    acao: "alterar_pergunta" as const,
    nome: "Entrada",
    atual: "Qual a cor?",
    nova: "Qual a textura?",
  };
  const montar = (final: string) =>
    grafoDoRoteiro({ acao: "roteiro_de_atendimento", nome: q.nome, perguntas: [q.atual, final] });
  const g = montar("E o tamanho?");
  const novo = trocarPergunta(g, q);
  const esperado = structuredClone(g);
  Object.assign(esperado.nodes[1]!.config, { question: q.nova, label: q.nova });
  expect(novo).toEqual(esperado);
  expect(() => trocarPergunta(montar(q.atual), q)).toThrow();
  expect(() => trocarPergunta({ ...g, novo: true }, q)).toThrow();
  expect(() => trocarPergunta(novo, q)).toThrow();
  expect(() => conferirOrigem(q, "Entrada Qual a cor?", 1)).toThrow();
});
