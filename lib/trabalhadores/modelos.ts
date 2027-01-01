import type { SupabaseClient } from "@supabase/supabase-js";

import { contasDaEmpresa } from "./contas";
import type { Autonomia, Funcao } from "./contratos";
import { criarTrabalhador } from "./equipe";
import { PLANTAS, type SegmentoDePlanta } from "./modelos-plantas";
import { ErroDeTrabalhador } from "./modulo";
import type { CriarTrabalhador, ModeloDeTrabalhador } from "./respostas";

interface Modelo {
  nome: string;
  segmento?: string;
  planta?: SegmentoDePlanta;
  descricao: string;
  funcoes: Funcao[];
  autonomia: Autonomia;
  missao: string;
  tarefas: ModeloDeTrabalhador["tarefas_sugeridas"];
}

const montador = (nome: string, segmento: string, planta: SegmentoDePlanta, inclui: string): Modelo => ({
  nome,
  segmento,
  planta,
  descricao: `Prepara uma operação inicial com ${inclui}. Você vê tudo antes, e a operação só é criada depois que você aprovar.`,
  funcoes: ["operador", "treinador"],
  autonomia: 2,
  missao: "Preparar a operação da empresa para vender e atender melhor, sempre com revisão de uma pessoa.",
  tarefas: [
    {
      titulo: "Preparar a operação inicial",
      pedido:
        "Veja o que a empresa já tem de funil, agenda, retornos, agente e conhecimento. Adapte o ponto de partida ao que existir, sem repetir, e prepare uma proposta única para eu revisar.",
      tipo: "preparar",
    },
  ],
});

const MODELOS: Record<string, Modelo> = {
  coordenador: {
    nome: "Coordenador",
    descricao: "Recebe um pedido grande, divide entre a equipe e junta as entregas em uma resposta só.",
    funcoes: ["coordenador"],
    autonomia: 2,
    missao: "Dividir pedidos grandes em partes claras, acompanhar e entregar uma conclusão única.",
    tarefas: [
      {
        titulo: "Melhorar o atendimento da semana",
        pedido: "Descubra os três maiores problemas do atendimento nos últimos 7 dias e prepare uma melhoria para cada um.",
        tipo: "investigar",
      },
    ],
  },
  analista: {
    nome: "Analista",
    descricao: "Lê conversas e números e mostra o que está fazendo a empresa perder tempo ou vendas, com provas.",
    funcoes: ["analista"],
    autonomia: 1,
    missao: "Mostrar o que acontece de verdade no atendimento, sempre com a conversa que prova.",
    tarefas: [
      {
        titulo: "Por que os clientes não fecham",
        pedido: "Leia as conversas do período e mostre os principais motivos de perda, com exemplos.",
        tipo: "investigar",
      },
      {
        titulo: "Perguntas que ficaram sem resposta",
        pedido: "Encontre as perguntas de clientes que a equipe ou a IA não responderam bem.",
        tipo: "investigar",
      },
    ],
  },
  treinador: {
    nome: "Treinador do agente",
    descricao: "Prepara melhorias no agente que atende os clientes e testa antes de você publicar. Não lê conversas: para partir delas, peça antes uma análise ao Analista.",
    funcoes: ["treinador", "testador"],
    autonomia: 2,
    missao: "Melhorar as respostas do agente, uma mudança pequena por vez, sempre comparada com a versão atual.",
    tarefas: [
      {
        titulo: "Melhorar as respostas do agente",
        pedido: "Revise as instruções, as ferramentas e os materiais do agente, prepare a melhoria que mais ajuda o cliente e compare com a versão atual.",
        tipo: "preparar",
      },
    ],
  },
  operador: {
    nome: "Operador do funil",
    descricao: "Encontra negócios parados e prepara os próximos passos para a equipe.",
    funcoes: ["operador"],
    autonomia: 2,
    missao: "Não deixar negócio parado sem próximo passo.",
    tarefas: [
      {
        titulo: "Negócios parados",
        pedido: "Encontre negócios parados há mais de 5 dias e prepare uma tarefa para o responsável de cada um.",
        tipo: "preparar",
      },
    ],
  },
  "montar-comercio": montador("Montador para lojas", "Comércio", "comercio", "funil de vendas, atendente e retorno de pedido sem pagamento"),
  "montar-clinica": montador("Montador para clínicas", "Clínica", "clinica", "funil de pacientes, tipos de consulta, recepção e retorno de quem não marcou"),
  "montar-servicos": montador("Montador para serviços", "Serviços", "servicos", "funil de orçamentos, visitas, atendente e retorno de orçamento sem resposta"),
  "montar-infoproduto": montador("Montador para cursos e produtos digitais", "Infoproduto", "infoproduto", "funil de matrículas, atendente e retorno de pagamento não concluído"),
  "montar-imobiliaria": montador("Montador para imobiliárias", "Imobiliária", "imobiliaria", "funil de imóveis, visitas, atendente e retorno depois da visita"),
};

export function listarModelos(t: (texto: string) => string): ModeloDeTrabalhador[] {
  return Object.entries(MODELOS).map(([id, m]) => ({
    id,
    nome: t(m.nome),
    segmento: m.segmento ? t(m.segmento) : null,
    descricao: t(m.descricao),
    funcoes: m.funcoes,
    autonomia: m.autonomia,
    tarefas_sugeridas: m.tarefas.map((x) => ({ ...x, titulo: t(x.titulo), pedido: t(x.pedido) })),
  }));
}

/** A planta vai como ponto de partida de uma simulação: só `trabalho_prever` e `trabalho_propor` a usam. */
const instrucoesDaPlanta = (segmento: SegmentoDePlanta) =>
  `Ponto de partida desta operação, no formato da operação operacao.montar.
Primeiro veja o que a empresa já tem. Tire o que ela já resolveu e adapte os nomes ao jeito dela.
Veja também o conhecimento cadastrado e ligue ao agente, em materiais, o que ajuda a responder clientes. O que está com chunks_count 0 ainda não foi preparado e não pode ser ligado: diga na justificativa o nome dele e que falta o preparo. Se não houver nada que sirva, diga na justificativa que ele começa sem material e o que vale cadastrar.
Simule com trabalho_prever, corrija os impedimentos e só então proponha. Não crie nada fora da proposta.

${JSON.stringify(PLANTAS[segmento])}`;

/** Cria o trabalhador do modelo, já na conexão que a pessoa tem ligada. */
export async function usarModelo(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  id: string,
  t: (texto: string) => string,
): Promise<string> {
  const modelo = Object.hasOwn(MODELOS, id) ? MODELOS[id] : undefined;
  if (!modelo) throw new ErroDeTrabalhador("nao_encontrado");
  const contas = (await contasDaEmpresa(admin, orgId)).filter((c) => c.modalidade !== "conta" || c.titular === autor);
  const conta = contas.find((c) => c.situacao === "conectada") ?? contas[0];
  const dados: CriarTrabalhador = {
    nome: t(modelo.nome),
    funcoes: modelo.funcoes,
    autonomia: modelo.autonomia,
    missao: t(modelo.missao),
    instrucoes: modelo.planta ? instrucoesDaPlanta(modelo.planta) : null,
    ...(conta ? { programa: conta.programa, modalidade: conta.modalidade } : {}),
  };
  return criarTrabalhador(admin, orgId, autor, dados, id);
}
