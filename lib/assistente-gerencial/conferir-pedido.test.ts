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

it("distingue mudança de horário e cancelamento sem revelar detalhes privados", async () => {
  const existente = {
    tipo: "compromisso",
    id: "id-sigiloso",
    dono: "nome-privado",
    titulo: "titulo-sigiloso",
    inicio: "2027-01-20T14:00:00Z",
    fim: "2027-01-20T14:30:00Z",
    fuso: "America/Sao_Paulo",
  };
  const passos = [
    {
      ...existente,
      alteracao: { acao: "remarcar", inicio: "2027-01-20T14:30:00Z", fim: "2027-01-20T15:00:00Z" },
    },
    { ...existente, alteracao: { acao: "cancelar", motivo: "motivo-privado" } },
  ];
  let saida = "";
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    saida = JSON.stringify(p.messages);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  await conferirPedido({
    ...pedido,
    planos: [
      { dados: { passos: passos.map((acao) => ({ tipo: "catalogo", acao })) } } as unknown as Plano,
    ],
  });
  expect(saida).toContain("remarcar");
  expect(saida).toContain("cancelar");
  expect(saida).toContain("2027-01-20T15:00:00Z");
  expect(saida).not.toMatch(/sigiloso|privado/);
});

it("confere o destino e os efeitos do repasse, a versão e o lote sem expor registros da conta", async () => {
  const passos = [
    {
      tipo: "catalogo",
      acao: {
        tipo: "repasse",
        atendente: "Lia",
        negocio: "fica",
        nomeNumero: "Confidencial",
        destino: "id-privado",
      },
    },
    {
      tipo: "catalogo",
      acao: {
        tipo: "versao_do_agente",
        pedido: { agente: "Confidencial", acao: "publicar_agente", numero: 2 },
        canal: "id-privado",
        pausado: true,
      },
    },
    {
      tipo: "operacao_empresa",
      pedido: { acao: "desfazer_importacao", lote: "Feira" },
      quantidade: 2,
      afetadas: ["Confidencial", "id-privado"],
    },
  ];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = JSON.stringify(p.messages[0]?.content);
    expect(texto).not.toMatch(/Confidencial|id-privado/);
    for (const detalhe of [
      "atendente",
      "fica",
      "envia_mensagem",
      "tem_canal",
      "pausado",
      "excluir_apenas_empresas_novas_do_proprio_lote",
    ])
      expect(texto).toContain(detalhe);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (await conferirPedido({ ...pedido, planos: [{ dados: { passos } } as unknown as Plano] }))
      .estado,
  ).toBe("coberto");
});

it("expõe as intenções e a nota solicitadas ao revisor sem nomes privados ou IDs", async () => {
  const passos = [
    {
      tipo: "catalogo",
      acao: {
        tipo: "configuracao_ia",
        pedido: {
          tipo: "roteador",
          nome: "Recepção",
          canal: "Privado",
          intencoes: [
            { agente: "Lia", nome: "Reserva", exemplos: ["Agendar"], descricao: "Privado" },
          ],
        },
        id: "id-oculto",
      },
    },
    {
      tipo: "catalogo",
      acao: {
        tipo: "desfecho",
        efeito: { acao: "encerrar_caso", titulo: "Privado", nota: "Resolvido em loja" },
      },
    },
  ];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = JSON.stringify(p.messages[0]?.content);
    expect(texto).not.toMatch(/Privado|id-oculto/);
    for (const k of ["intencoes", "agente", "pausado", "resposta_ao_cliente", "nota"])
      expect(texto).toContain(k);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (
      await conferirPedido({
        ...pedido,
        mensagens: [
          { role: "user", content: "Recepção, Reserva, Lia, Agendar. Resolvido em loja" },
        ],
        planos: [{ dados: { passos } } as unknown as Plano],
      })
    ).estado,
  ).toBe("coberto");
});

it("confere ações e alvos da revisão sem revelar nomes obtidos na conta ou documentos", async () => {
  const passos = [
    { tipo: "etapa_do_funil", pedido: { acao: "arquivar_etapa", funil: "Loja", atual: "Ofertas" } },
    {
      tipo: "registro_comercial",
      efeito: {
        acao: "participante",
        modo: "vincular",
        alvo: { origem: "negocio", nome: "Loja", pessoa: "Pessoa privada" },
        contato: { nome: "Lia" },
        papel: "parceiro",
      },
    },
    {
      tipo: "operacao_ia",
      pessoa: "Pessoa privada",
      efeito: { acao: "iniciar_fluxo", fluxo: { nome: "Revisão" } },
    },
    {
      tipo: "sugerir_campo",
      nome: "Loja",
      arquivo: "privado.pdf",
      rotulo: "Cidade",
      trecho: "trecho confidencial com informação privada",
      valor: "informação privada",
    },
  ];
  const planos = [
    {
      dados: {
        passos: passos.map((acao) => ({ tipo: "catalogo", acao: { ...acao, id: "id-interno" } })),
      },
    },
  ] as unknown as Plano[];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const dados = JSON.stringify(p.messages);
    expect(dados).not.toMatch(
      /id-interno|Pessoa privada|privado.pdf|trecho confidencial|informação privada/,
    );
    for (const valor of [
      "inclui_trecho_com_valor",
      "arquivar_etapa",
      "Ofertas",
      "Loja",
      "vincular",
      "parceiro",
      "Lia",
      "iniciar_fluxo",
      "Revisão",
      "Cidade",
    ])
      expect(dados).toContain(valor);
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  await conferirPedido({
    ...pedido,
    mensagens: [
      {
        role: "user",
        content:
          "Na Loja arquive Ofertas, vincule Lia como parceiro, inicie Revisão e proponha a Cidade.",
      },
    ],
    planos,
  });
});

it("mostra ao revisor os vínculos citados disponíveis no formulário e só as alterações reais da edição", async () => {
  const antes = { titulo: "Ligar", prazo: null, responsavel: { id: "privado", nome: "Gerente" } };
  const passos = [
    {
      tipo: "catalogo",
      acao: { tipo: "editar_tarefa", antes, depois: { ...antes, titulo: "Retornar" } },
    },
  ];
  const planos = [{ dados: { passos } } as unknown as Plano];
  const tarefa = {
    title: "Ligar",
    description: "",
    prazo: null,
    hora: null,
    para_mim: true,
    opcoes: [
      { contact_id: "privado", contato: "Lia", lead_id: "privado", negocio: "Confidencial" },
    ],
  };
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = String(p.messages[0]?.content);
    expect(texto).not.toMatch(/privado|Confidencial|Gerente/);
    const d = JSON.parse(texto);
    expect(d.formulario.vinculos_para_escolha).toEqual([
      { contato: "Lia", negocio: "(resolvido no CRM)" },
    ]);
    expect(d.revisoes[0][0].alteracoes).toEqual({ novo_titulo: "Retornar" });
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (
      await conferirPedido({
        ...pedido,
        mensagens: [{ role: "user", content: "Para Lia, crie Ligar e renomeie para Retornar" }],
        planos,
        tarefa,
      })
    ).estado,
  ).toBe("coberto");
});

it("confere o intervalo relativo do retorno com o relógio do servidor sem revelar a promessa privada", async () => {
  const inicio = Date.now(),
    quando = new Date(inicio + 12 * 3600000).toISOString();
  const acao = {
    tipo: "operacao_ia",
    pessoa: "Lia",
    efeito: { acao: "agendar_retorno", quando, motivo: "privado", promessa: "privada" },
  };
  const planos = [{ dados: { passos: [{ tipo: "catalogo", acao }] } } as unknown as Plano];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = String(p.messages[0]?.content);
    expect(texto).not.toMatch(/privado|privada/);
    const r = JSON.parse(texto).revisoes[0][0];
    expect(r.quando).toBe(quando);
    expect(Date.parse(r.conferido_em_utc)).toBeGreaterThanOrEqual(inicio);
    expect(Date.parse(r.conferido_em_utc)).toBeLessThanOrEqual(Date.now());
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (
      await conferirPedido({
        ...pedido,
        mensagens: [{ role: "user", content: "Agende retorno para Lia daqui a 12 horas" }],
        planos,
      })
    ).estado,
  ).toBe("coberto");
});

it("confere o rótulo padrão de perda sem compartilhar motivos personalizados ausentes da fala", async () => {
  const passos = ["other", "Análise privada"].map((motivo) => ({
    tipo: "catalogo",
    acao: {
      tipo: "registro_comercial",
      efeito: {
        acao: "encerrar_negocio",
        alvo: { origem: "negocio", nome: "Loja" },
        resultado: "lost",
        motivo,
      },
    },
  }));
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (p) => {
    const texto = String(p.messages[0]?.content);
    expect(texto).not.toContain("Análise privada");
    expect(JSON.parse(texto).revisoes[0][0].motivo).toBe("Outro motivo");
    return { result: { text: '{"estado":"coberto","pergunta":null}' } } as never;
  });
  expect(
    (await conferirPedido({ ...pedido, planos: [{ dados: { passos } } as unknown as Plano] }))
      .estado,
  ).toBe("coberto");
});
