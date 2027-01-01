import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type {
  AnaliseDetalhe,
  EventosDaTarefa,
  PropostaDetalhe,
  TarefaDetalhe,
  TarefaResumo,
} from "@/lib/trabalhadores/respostas";

/** Empresa, pessoas e textos inventados. */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Resposta = unknown | ((corpo: unknown) => unknown);
type Metodo = "get" | "post" | "patch" | "put" | "delete";

/** O `apiClient` das telas: responde pelo começo do caminho e guarda o que foi enviado. */
export function criarApi() {
  const respostas = new Map<string, Resposta>();
  const chamadas: { metodo: Metodo; caminho: string; corpo: unknown; opcoes: unknown }[] = [];
  const chamar = (metodo: Metodo) =>
    vi.fn(async (url: string, corpo?: unknown, opcoes?: unknown) => {
      const caminho = url.replace("/api/v1/trabalhadores", "");
      chamadas.push({ metodo, caminho, corpo, opcoes });
      const chave = [...respostas.keys()]
        .filter((k) => `${metodo} ${caminho}`.startsWith(k))
        .sort((a, b) => b.length - a.length)[0];
      if (!chave) throw new ApiError(500, "sem_resposta", undefined, "r", `sem resposta para ${metodo} ${caminho}`);
      const r = respostas.get(chave);
      const valor = typeof r === "function" ? (r as (c: unknown) => unknown)(corpo) : r;
      if (valor instanceof Error) throw valor;
      return valor;
    });
  return {
    cliente: { get: chamar("get"), post: chamar("post"), patch: chamar("patch"), put: chamar("put"), delete: chamar("delete") },
    responder: (chave: string, r: Resposta) => void respostas.set(chave, r),
    enviadas: (metodo: Metodo, comeco = "") => chamadas.filter((c) => c.metodo === metodo && c.caminho.startsWith(comeco)),
    limpar: () => {
      respostas.clear();
      chamadas.length = 0;
    },
  };
}

export function montar(tela: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { qc, ...render(<QueryClientProvider client={qc}>{tela}</QueryClientProvider>) };
}

export const tarefa = (campos: Partial<TarefaResumo> = {}): TarefaResumo => ({
  id: uuid(1),
  titulo: "Revisão das conversas",
  tipo: "investigar",
  situacao: "em_execucao",
  motivo: null,
  prioridade: "normal",
  prazo_em: null,
  origem: "pessoa",
  trabalhador: { id: uuid(9), nome: "Analista da loja" },
  autor: { id: uuid(8), nome: "Marina Prado" },
  tarefa_mae_id: null,
  filhas_total: 0,
  filhas_encerradas: 0,
  decisoes_pendentes: 0,
  sem_confirmacao: 0,
  aplicando: false,
  falta: null,
  falta_ate: null,
  criada_em: "2026-12-21T12:00:00Z",
  atualizada_em: "2026-12-21T12:00:00Z",
  encerrada_em: null,
  ...campos,
});

const semConsumo = {
  entrada: null,
  entrada_em_cache: null,
  saida: null,
  custo_microdolares: null,
  chamadas: 0,
  duracao_segundos: null,
};

export const detalhe = (campos: Partial<TarefaDetalhe> = {}): TarefaDetalhe => ({
  ...tarefa(),
  pedido: "Descubra o que a IA não soube responder.",
  objetivo: null,
  criterio: null,
  resumo_final: null,
  autonomia: 2,
  de: "2026-12-14",
  ate: "2026-12-20",
  modo_de_leitura: "rapida",
  canal: null,
  funil: null,
  verba_centavos: null,
  gasto_microdolares: null,
  mandato: null,
  rotina: null,
  mae: null,
  filhas: [],
  dependencias: [],
  dependentes: [],
  vinculos: [],
  comentarios: [],
  entregas: [],
  propostas: [],
  execucoes: [],
  consumo: semConsumo,
  evento_seq: 0,
  acoes_permitidas: ["pausar", "cancelar"],
  ...campos,
});

export const eventos = (campos: Partial<EventosDaTarefa> = {}): EventosDaTarefa => ({
  eventos: [],
  ultimo_seq: 0,
  tem_mais: false,
  situacao: "em_execucao",
  ...campos,
});

export const proposta = (campos: Partial<PropostaDetalhe> = {}): PropostaDetalhe => ({
  id: uuid(2),
  tarefa_id: uuid(1),
  operacao: "negocios.tarefa",
  titulo: "Tarefas para negócios parados",
  situacao: "em_revisao",
  reversivel: true,
  papel_para_aprovar: "manager",
  posso_decidir: true,
  itens_total: 2,
  itens_com_efeito: 0,
  itens_sem_confirmacao: 0,
  valida_ate: "2099-01-01T00:00:00Z",
  criada_em: "2026-12-21T12:00:00Z",
  tarefa_titulo: "Revisão das conversas",
  trabalhador: null,
  justificativa: null,
  impressao: "impressao-da-primeira-versao",
  efeitos: [],
  itens: [10, 11].map((n) => ({
    id: uuid(n),
    ordem: n,
    alvo_tipo: "negocio",
    alvo_id: uuid(n + 100),
    alvo_rotulo: `Negócio ${n}`,
    acao: "criar_tarefa",
    antes: null,
    depois: { titulo: `Ligar para o cliente do negócio ${n}` },
    efeitos: [],
    situacao: "pendente" as const,
    motivo: null,
    aplicado_em: null,
  })),
  custo_microdolares: null,
  ensaio_id: null,
  achado_id: null,
  substitui_id: null,
  substituida_por: null,
  decisoes: [],
  ...campos,
});

export const analise = (campos: Partial<AnaliseDetalhe> = {}): AnaliseDetalhe => ({
  id: uuid(3),
  tarefa_id: uuid(1),
  titulo: "Conversas da semana",
  trabalhador: null,
  modo: "rapida",
  de: "2026-12-14",
  ate: "2026-12-20",
  fuso: "America/Sao_Paulo",
  resumo: null,
  cobertura: {
    no_periodo: 214,
    selecionadas: 120,
    inteiras: 110,
    parciais: 4,
    nao_lidas: 6,
    so_texto: true,
    anexos_nao_lidos: 17,
  },
  metricas: [],
  achados: [
    {
      id: uuid(4),
      categoria: "pergunta_sem_resposta",
      titulo: "Parcelamento sem resposta",
      texto: "Clientes perguntam e a IA não responde.",
      situacao: "novo",
      motivo_ignorado: null,
      confere: null,
      correcao: null,
      tarefa_id: null,
      versao_do_agente: null,
      provas: [
        {
          id: uuid(5),
          conversation_id: uuid(6),
          contato: "Contato de exemplo",
          em: "2026-12-15T12:00:00Z",
          mensagens: [
            { message_id: uuid(7), de: "cliente", texto: "Dá para parcelar?", em: "2026-12-15T12:00:00Z", sustenta: true },
          ],
        },
      ],
    },
  ],
  criada_em: "2026-12-21T12:00:00Z",
  ...campos,
});
