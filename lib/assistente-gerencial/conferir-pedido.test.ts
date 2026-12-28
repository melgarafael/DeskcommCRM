// @vitest-environment node
import { expect, it, vi } from "vitest";
import { conferirPedido } from "./conferir-pedido";
import { responderComIaDaEmpresa } from "./modelo";
import type { Plano } from "./plano";
vi.mock("./modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
const pedido = {
  org: "empresa",
  mensagens: [{ role: "user", content: "Para Lia, crie a tarefa Ligar" }],
  planos: [
    {
      assinatura: "nao-compartilhar",
      dados: {
        passos: [
          {
            tipo: "tarefa",
            titulo: "Ligar",
            prazo: "2027-01-20T13:00:00Z",
            contato: { id: "id-do-banco", nome: "Lia" },
            responsavel: { id: "identidade", nome: "Nome confidencial" },
            negocio: null,
          },
        ],
      },
    } as unknown as Plano,
  ],
};
it("usa um segundo leitor sem ferramentas e sem transportar o plano ou os identificadores", async () => {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    expect(p.tools).toBeUndefined();
    expect(p.organizationId).toBe("empresa");
    const texto = JSON.stringify(p.messages);
    expect(texto).not.toMatch(/nao-compartilhar|id-do-banco|identidade|Nome confidencial/);
    expect(texto).toContain("Ligar");
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect((await conferirPedido(pedido)).estado).toBe("coberto");
});
it.each(["sim", "", '{"estado":"coberto","pergunta":null,"executar":true}', '{"estado":"feito"}'])(
  "recusa parecer inválido %s",
  async (text) => {
    vi.mocked(responderComIaDaEmpresa).mockResolvedValueOnce({ result: { text } } as never);
    expect((await conferirPedido(pedido)).estado).toBe("indisponivel");
  },
);

it("distingue filtros e edição de instruções sem repassar o conteúdo privado do rascunho", async () => {
  const contato = { nome: "Lia" };
  const regra = { tipo: "regra", ativa: true, nome: "Triagem" };
  const tarefa = { funil: { name: "Loja" }, titulo: "Ligar", vence_em_dias: 1 };
  const passos = [
    { tipo: "catalogo", acao: { tipo: "tratamento", contato, depois: "Li" } },
    { ...regra, entrada: "VIP", tarefa_da_etapa: { ...tarefa, etapa: { name: "Orçamento" } } },
    { ...regra, tarefa_da_entrada: { ...tarefa, etiqueta: "VIP", entrada: { nome: "Feira" } } },
    {
      tipo: "catalogo",
      acao: {
        tipo: "agente",
        nome: "Loja",
        operacao: { tipo: "instrucao", trecho: "Trecho privado", texto: "Instrução privada" },
      },
    },
  ];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const resumo = JSON.stringify(p.messages);
    expect(resumo).not.toMatch(/Trecho privado|Instrução privada/);
    const msg = p.messages[0]!;
    const dados = JSON.parse(String(msg.content));
    expect(dados.revisoes[0]).toMatchObject([
      { campo: "display_name", novo: "Li" },
      { etapa: "Orçamento", etiqueta: "VIP", dias: 1, para: "dono_do_negocio" },
      { entrada: "Feira", etiqueta: "VIP", dias: 1 },
      { modo: "substituir", publicar: false },
    ]);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (
      await conferirPedido({
        ...pedido,
        mensagens: [
          { role: "user", content: "Lia, Li, Triagem, Loja, Orçamento, VIP, Feira, Ligar" },
        ],
        planos: [{ dados: { passos } } as unknown as Plano],
      })
    ).estado,
  ).toBe("coberto");
});

it("confere etapas, prazos e vínculos de implantação sem revelar instruções ou textos não citados", async () => {
  const passos = [
    {
      recurso: "fluxo",
      nome: "Retorno",
      etapas: [
        { acao: "lembrete", espera_minutos: 45, vence_em_dias: 1, texto: "Rever medidas" },
        { acao: "mensagem", espera_minutos: 90, texto: "Mensagem confidencial" },
      ],
    },
    {
      recurso: "agente",
      nome: "Consultor",
      fluxo: "Retorno",
      instrucoes: "Instrução privada",
      ferramentas: [],
    },
    {
      recurso: "automacao",
      nome: "Entrada",
      efeito: { acao: "iniciar", fluxo: "Retorno" },
      etiqueta: "Etiqueta privada",
    },
  ].map((conteudo) => ({
    tipo: "implantacao",
    modo: "criar",
    conteudo,
    materiais: [],
    fluxo_id: conteudo.recurso === "fluxo" ? null : "identificador-privado",
  }));
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    expect(JSON.stringify(p.messages)).not.toMatch(
      /Mensagem confidencial|Instrução privada|Etiqueta privada|identificador-privado/,
    );
    expect(JSON.parse(String(p.messages[0]!.content)).revisoes[0]).toMatchObject([
      {
        etapas: [
          { acao: "lembrete", espera_minutos: 45, vence_em_dias: 1, titulo: "Rever medidas" },
          { acao: "mensagem", espera_minutos: 90 },
        ],
      },
      { fluxo: true, acompanhamento: "Retorno", ferramentas: 0 },
      { efeito: "iniciar", acompanhamento: "Retorno" },
    ]);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  const r = await conferirPedido({
    ...pedido,
    mensagens: [{ role: "user", content: "Consultor, Retorno, Rever medidas, Entrada" }],
    planos: [{ dados: { passos } } as unknown as Plano],
  });
  expect(r.estado).toBe("coberto");
});

it("diferencia cada cadastro, estoque zero e início de campanha sem expor dados resolvidos", async () => {
  const passos = [
    { tipo: "empresa", nome: "Oficina", cnpj: "valor privado" },
    { tipo: "produto", nome: "Revisão", codigo: "QA1", preco_cents: 12890, estoque: null },
    { tipo: "produto", nome: "Peça", codigo: "QA2", preco_cents: 790, estoque: 0 },
    {
      tipo: "proposta",
      nome: "Orçamento",
      negocio: "Venda",
      validade: "2027-03-06",
      itens: [
        {
          descricao: "valor privado",
          codigo_produto: "QA1",
          quantidade: 2,
          preco_unitario_cents: 12890,
        },
      ],
    },
    {
      tipo: "campanha",
      nome: "Feira",
      canal: "email",
      incluir_etiquetas: ["VIP"],
      excluir_etiquetas: ["valor privado"],
      mensagem: "valor privado",
    },
  ].map((cadastro) => ({
    tipo: "catalogo",
    acao: { tipo: "cadastro_comercial", cadastro, moeda: "BRL", id: "valor privado" },
  }));
  const outros = [
    {
      tipo: "acao_campanha",
      acao: "iniciar",
      nome: "Feira",
      canal: "email",
      amostra: ["valor privado"],
    },
    { tipo: "selecao_prospeccao", lista: "Evento", empresa: "Oficina", selecionar: false },
  ];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = String(p.messages[0]!.content);
    expect(texto).not.toContain("valor privado");
    expect(JSON.parse(texto).revisoes[0]).toMatchObject([
      { tipo: "empresa", nome: "Oficina", com_cnpj: true },
      { tipo: "produto", codigo: "QA1", preco_centavos: 12890, controla_estoque: false },
      { tipo: "produto", codigo: "QA2", controla_estoque: true, estoque_inicial: 0 },
      { tipo: "proposta", negocio: "Venda", itens: [{ codigo: "QA1", quantidade: 2 }] },
      { tipo: "campanha", modo: "rascunho", incluir: ["VIP"] },
      { tipo: "acao_campanha", acao: "iniciar" },
      { tipo: "selecao_prospeccao", empresa: "Oficina", selecionar: false },
    ]);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  const plano = {
    dados: { passos: [...passos, ...outros.map((acao) => ({ tipo: "catalogo", acao }))] },
  } as unknown as Plano;
  expect(
    (
      await conferirPedido({
        ...pedido,
        mensagens: [
          { role: "user", content: "Oficina Revisão QA1 Peça QA2 Venda Feira VIP Evento" },
        ],
        planos: [plano],
      })
    ).estado,
  ).toBe("coberto");
});
