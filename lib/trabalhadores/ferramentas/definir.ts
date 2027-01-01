import type { z } from "zod";

import type { McpToolCategory, McpToolDefinition } from "@/lib/mcp/types";

import { RecusaDaAnalise } from "../analise/banco";
import type { Autonomia, Funcao } from "../contratos";
import { RecusaDeProposta } from "../propostas/comum";
import { SERVICOS } from "./ligacao";
import { RecusaDoServico, type CtxDoTrabalhador, type ServicosDoTrabalhador } from "./servicos";

/** Escopo que só o token de uma execução tem (`../token`). A criação manual de token o recusa. */
export const ESCOPO_DE_AGIR = "trabalhador:agir";

/** Quem usa esta porta. O contribuidor trabalha no projeto isolado dele, sem ela. */
export const TODAS_AS_FUNCOES: readonly Funcao[] = ["coordenador", "analista", "treinador", "operador", "testador"];

export interface FerramentaDoTrabalhador extends McpToolDefinition {
  funcoes: readonly Funcao[];
  autonomiaMinima: Autonomia;
  servico: keyof ServicosDoTrabalhador;
}

const MENSAGENS: Readonly<Record<string, string>> = {
  conversa_fora_do_alcance: "Esta conversa não está entre as desta tarefa. Use as de trabalho_conversas_proximas.",
  verba_obrigatoria: "Esta tarefa tem verba: diga em verba_centavos quanto a subtarefa pode gastar.",
  sem_trabalhador: "Ninguém ativo na equipe tem a função que esta subtarefa pede.",
  mandato_so_da_pessoa: "Só a pessoa que criou a tarefa dá autorização antecipada.",
  fora_do_alcance_da_mae:
    "A subtarefa não alcança mais do que a sua tarefa: use o mesmo canal e funil, um período dentro do seu, um modo de leitura que não " +
    "seja mais amplo, e só vínculos que já são seus ou de conversa que você leu.",
  ferramenta_fora_da_mae: "Você não pode dar à subtarefa uma ferramenta que você não tem.",
  autonomia_maior_que_a_da_mae: "A subtarefa não pode ter mais autonomia que a sua.",
  verba_maior_que_a_da_mae: "A verba pedida é maior do que a que resta na sua tarefa.",
  periodo_invalido: "O período pedido não vale: mande as duas datas, em ordem.",
  profundidade_maxima: "Esta tarefa já está no último nível: faça você mesmo, sem delegar.",
  filhas_demais: "Você já criou o máximo de subtarefas desta tarefa.",
  dependencia_inexistente: "depende_de só aceita subtarefas criadas por você nesta tarefa.",
  trabalhador_indisponivel: "Este trabalhador está pausado ou foi arquivado. Escolha outro em trabalho_equipe.",
  alvo_fora: "Um dos clientes citados não pode mais ser usado aqui. Tire-o do pedido.",
  referencia_de_outra_empresa: "Um dos ids não existe nesta empresa. Confira os ids antes de repetir.",
  prova_nao_lida: "Só dá para citar mensagem que esta tarefa leu. Leia a conversa antes.",
  tarefa_redigida: "O texto desta tarefa foi apagado a pedido de um cliente, e ela não recebe mais nada. Encerre.",
  tarefa_encerrada: "Esta tarefa já terminou. Encerre.",
  execucao_encerrada: "Esta execução já terminou. Encerre.",
};

/**
 * A recusa de regra de qualquer área, na forma única que chega ao programa; `null` = é falha, não recusa.
 * As áreas não conhecem esta porta: cada uma lança a sua, e o banco, `trabalhadores_<codigo>`.
 */
export function comoRecusa(err: unknown): RecusaDoServico | null {
  if (err instanceof RecusaDoServico) return err;
  if (err instanceof RecusaDaAnalise) return new RecusaDoServico(err.codigo, err.mensagem);
  if (err instanceof RecusaDeProposta) return new RecusaDoServico(err.codigo, err.frase, err.detalhes);
  const codigo = err instanceof Error ? /(?:^|: )trabalhadores_([a-z0-9_]+)$/.exec(err.message)?.[1] : undefined;
  return codigo ? new RecusaDoServico(codigo) : null;
}

interface Definicao<S extends z.ZodRawShape, N extends keyof ServicosDoTrabalhador> {
  name: string;
  description: string;
  funcoes: readonly Funcao[];
  autonomiaMinima?: Autonomia;
  category?: Extract<McpToolCategory, "read" | "write">;
  inputSchema: S;
  servico: N;
  /** Campos que vão à auditoria como vieram: ids e códigos. Os outros viram só o nome do campo. */
  auditar?: readonly (keyof S & string)[];
  executar: (servico: ServicosDoTrabalhador[N], entrada: z.infer<z.ZodObject<S>>, ctx: CtxDoTrabalhador) => Promise<unknown>;
}

export function definir<S extends z.ZodRawShape, N extends keyof ServicosDoTrabalhador>(d: Definicao<S, N>): FerramentaDoTrabalhador {
  const auditaveis: readonly string[] = d.auditar ?? [];
  return {
    name: d.name,
    description: d.description,
    inputSchema: d.inputSchema,
    category: d.category ?? "read",
    requiresRole: "agent",
    requiresScope: ESCOPO_DE_AGIR,
    funcoes: d.funcoes,
    autonomiaMinima: d.autonomiaMinima ?? 1,
    servico: d.servico,
    redigirParaAuditoria: (args) =>
      Object.fromEntries(Object.entries(args).map(([campo, valor]) => [campo, auditaveis.includes(campo) ? valor : "[omitido]"])),
    handler: async (entrada, { trabalho }) => {
      const servico = SERVICOS[d.servico] as ServicosDoTrabalhador[N] | undefined;
      // Só `lib/mcp/server.ts` preenche `trabalho`, depois de conferir a execução no banco.
      if (!trabalho || !servico) return { erro: "ferramenta_nao_permitida", mensagem: "Esta ferramenta não está disponível aqui." };
      try {
        return await d.executar(servico, entrada as z.infer<z.ZodObject<S>>, trabalho);
      } catch (err) {
        const recusa = comoRecusa(err);
        if (!recusa) throw err;
        return {
          erro: recusa.codigo,
          mensagem: recusa.mensagem ?? MENSAGENS[recusa.codigo] ?? "O pedido não foi aceito. Mude o pedido ou pergunte à pessoa; não repita igual.",
          ...(recusa.detalhes ? { detalhes: recusa.detalhes } : {}),
        };
      }
    },
  };
}
