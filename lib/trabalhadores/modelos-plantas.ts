import type { z } from "zod";

import type { operacaoMontarSchema } from "./operacoes/montar";

/** O formato de `operacao.montar`. Só o tipo: importar a operação aqui puxaria o motor do agente. */
export type Planta = z.input<typeof operacaoMontarSchema>;
type Etapa = NonNullable<NonNullable<Planta["funil"]>["etapas"]>[number];
type Servico = NonNullable<Planta["tipos_de_agendamento"]>[number];
type Retorno = NonNullable<Planta["retornos"]>[number];

const DIA = 1440;
const etapa = (chave: string, nome: string, descricao: string, horas?: number): Etapa => ({
  chave,
  nome,
  descricao,
  ...(horas ? { horas } : {}),
});
const ganho = (nome: string, descricao: string): Etapa => ({ chave: "ganho", nome, tipo: "ganho", descricao });
const perda = (nome: string, descricao: string): Etapa => ({ chave: "perdido", nome, tipo: "perda", descricao });
/** Nasce fora da agenda de quem marca: alguém confere e liga. */
const servico = (
  name: string,
  category: Servico["criar"]["category"],
  duration_minutes: number,
  location_kind: Servico["criar"]["location_kind"],
): Servico => ({ criar: { name, category, duration_minutes, location_kind }, ativo: false });
/** Sempre manual: quem escolhe o cliente que entra é uma pessoa. */
const retorno = (nome: string, ...mensagens: string[]): Retorno => ({
  nome,
  escada: {
    mensagens: mensagens.map((texto, i) => ({ texto, ...(i > 0 ? { depois_de_minutos: 2 * DIA } : {}) })),
    espera_da_resposta_minutos: DIA,
  },
  gatilho: { kind: "manual" },
});
const agente = (nome: string, oficio: string): NonNullable<Planta["agente"]> => ({
  nome,
  instrucoes: `${oficio}

Responda em português simples, com frases curtas e uma pergunta por vez.
Use só o que está no conhecimento da empresa. Se não souber, diga que vai confirmar e passe para uma pessoa da equipe.
Nunca invente preço, prazo, desconto ou disponibilidade.
Passe para uma pessoa quando o cliente pedir, reclamar ou estiver irritado.`,
});

export const PLANTAS = {
  comercio: {
    funil: {
      nome: "Vendas da loja",
      etapas: [
        etapa("novo", "Novo contato", "Chegou e ainda não disse o que procura.", 24),
        etapa("interesse", "Escolhendo produto", "Perguntou sobre um produto, tamanho, cor ou entrega.", 48),
        etapa("carrinho", "Falta pagar", "Escolheu o que quer e ainda não pagou.", 24),
        ganho("Comprou", "O pagamento foi confirmado."),
        perda("Não comprou", "Desistiu, achou caro ou parou de responder."),
      ],
    },
    agente: agente("Atendente da loja", "Você atende clientes de uma loja: tira dúvidas de produto, tamanho, troca e entrega, e ajuda a fechar a compra."),
    retornos: [
      retorno(
        "Pedido sem pagamento",
        "Oi! Seu pedido ficou separado aqui. Ficou alguma dúvida para concluir?",
        "Passando para saber se ainda quer os itens que escolheu. Se preferir, ajudo a trocar por outro.",
      ),
    ],
  },
  clinica: {
    funil: {
      nome: "Pacientes",
      etapas: [
        etapa("novo", "Primeiro contato", "Chegou e ainda não disse o que precisa.", 12),
        etapa("avaliacao", "Quer marcar", "Disse o que precisa e está escolhendo dia e horário.", 24),
        etapa("marcada", "Consulta marcada", "Tem dia e hora confirmados.", 168),
        etapa("proposta", "Decidindo o tratamento", "Passou pela consulta e está avaliando o tratamento.", 120),
        ganho("Em tratamento", "Aceitou o tratamento."),
        perda("Não seguiu", "Desistiu ou escolheu outro lugar."),
      ],
    },
    tipos_de_agendamento: [
      servico("Primeira consulta", "consulta", 40, "in_person"),
      servico("Retorno", "retorno", 20, "in_person"),
      servico("Procedimento", "procedimento", 60, "in_person"),
    ],
    agente: agente(
      "Recepção",
      `Você cuida da recepção de uma clínica: entende o que a pessoa precisa, explica como funciona a consulta e ajuda a marcar.
Não dê diagnóstico, não indique remédio e não interprete exame. Em sinal de urgência, oriente a procurar atendimento de emergência e passe para uma pessoa.`,
    ),
    retornos: [
      retorno(
        "Quis marcar e não marcou",
        "Oi! Ainda quer marcar sua consulta? Posso ver os próximos horários para você.",
        "Olá! Os horários desta semana estão acabando. Quer que eu procure um para você?",
      ),
    ],
  },
  servicos: {
    funil: {
      nome: "Orçamentos",
      etapas: [
        etapa("novo", "Pedido recebido", "Pediu informação ou orçamento.", 12),
        etapa("detalhes", "Entendendo o serviço", "Faltam detalhes, medidas ou uma visita.", 48),
        etapa("orcamento", "Orçamento enviado", "Recebeu o valor e está decidindo.", 96),
        ganho("Serviço fechado", "Aprovou o orçamento."),
        perda("Não fechou", "Recusou ou parou de responder."),
      ],
    },
    tipos_de_agendamento: [
      servico("Visita para orçamento", "orcamento", 60, "in_person"),
      servico("Conversa inicial", "call", 20, "phone"),
    ],
    agente: agente("Atendimento", "Você atende pedidos de uma empresa de serviços: entende o que a pessoa precisa, junta os detalhes para o orçamento e marca visita."),
    retornos: [
      retorno(
        "Orçamento sem resposta",
        "Oi! Conseguiu ver o orçamento que mandamos? Se quiser, explico qualquer item.",
        "Olá! Podemos ajustar o orçamento ao que cabe para você. Quer conversar sobre isso?",
      ),
    ],
  },
  infoproduto: {
    funil: {
      nome: "Matrículas",
      etapas: [
        etapa("novo", "Novo interessado", "Pediu informação sobre o curso.", 12),
        etapa("duvidas", "Tirando dúvidas", "Está comparando, perguntando sobre conteúdo, acesso ou garantia.", 48),
        etapa("pagamento", "Falta pagar", "Recebeu o link de pagamento e ainda não pagou.", 24),
        ganho("Matriculado", "O pagamento foi confirmado."),
        perda("Não entrou", "Desistiu ou parou de responder."),
      ],
    },
    tipos_de_agendamento: [servico("Conversa sobre o curso", "call", 20, "video_link")],
    agente: agente(
      "Atendimento do curso",
      `Você atende interessados em cursos e produtos digitais: explica o conteúdo, o acesso, a garantia e as formas de pagamento.
Nunca prometa resultado, renda ou prazo de aprendizado.`,
    ),
    retornos: [
      retorno(
        "Pagamento não concluído",
        "Oi! Vi que sua matrícula ficou pela metade. Teve algum problema no pagamento?",
        "Olá! Ainda quer entrar no curso? Posso tirar qualquer dúvida antes de você decidir.",
      ),
    ],
  },
  imobiliaria: {
    funil: {
      nome: "Imóveis",
      etapas: [
        etapa("novo", "Novo interessado", "Perguntou por um imóvel ou região.", 12),
        etapa("perfil", "Entendendo a busca", "Está contando o que procura: região, tamanho, valor, compra ou aluguel.", 48),
        etapa("visita", "Visita marcada", "Tem visita com dia e hora.", 168),
        etapa("proposta", "Negociando", "Gostou de um imóvel e está discutindo valor ou documentos.", 168),
        ganho("Contrato assinado", "Comprou ou alugou."),
        perda("Não seguiu", "Desistiu ou fechou com outra imobiliária."),
      ],
    },
    tipos_de_agendamento: [
      servico("Visita ao imóvel", "visita", 60, "in_person"),
      servico("Conversa com o corretor", "call", 20, "phone"),
    ],
    agente: agente("Atendimento da imobiliária", "Você atende quem procura imóvel: entende região, tamanho, valor e se é compra ou aluguel, e ajuda a marcar visita."),
    retornos: [
      retorno(
        "Visitou e não respondeu",
        "Oi! O que achou do imóvel que visitou? Posso procurar outros parecidos.",
        "Olá! Entraram imóveis novos na região que você procura. Quer que eu mande alguns?",
      ),
    ],
  },
} satisfies Record<string, Planta>;
export type SegmentoDePlanta = keyof typeof PLANTAS;
