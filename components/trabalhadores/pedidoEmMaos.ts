import type { ConversaDoAssistente } from "@/lib/trabalhadores/respostas";

/**
 * O pedido que o Assistente passa para a tela de tarefa nova. Fica na memória da aba, e não no
 * endereço: a pergunta pode citar um cliente, e endereço vai parar em registro de servidor.
 */
export const pedidoEmMaos: { texto: string; assistente: ConversaDoAssistente | null } = { texto: "", assistente: null };
