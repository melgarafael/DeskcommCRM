import type { ModelMessage } from 'ai';

/**
 * Bloco de texto vazio não sai do seam para provedor nenhum.
 *
 * Num passo que só chama ferramenta, a OpenAI devolve uma parte de texto VAZIA ao
 * lado da chamada. A fita do turno (`responseMessages`) carrega essa parte, e o
 * motor reenvia a fita no fechamento do turno (`checkpoint`). Quando o agente roda
 * na OpenAI e o fechamento roda na Anthropic — o binding do ponto escolheu o Haiku,
 * por exemplo —, a Anthropic recusa o pedido inteiro com 400
 * `messages: text content blocks must be non-empty`. A resposta ao cliente já saiu,
 * mas o fechamento falha: o resumo do turno não é gravado e o job é re-tentado.
 *
 * O caso irmão — a resposta vazia do PRÓPRIO fechamento — já é tratado em
 * `agent/abertura/checkpoint.ts` (#5781). Este cobre a fita que veio de OUTRO
 * provedor, e mora no seam porque é por aqui que toda chamada passa: um bloco vazio
 * (ou só de espaços, que a Anthropic também recusa) não diz nada a modelo nenhum.
 *
 * Só some a parte de TEXTO vazia. Chamada de ferramenta, resultado, imagem e
 * raciocínio ficam onde estavam; a mensagem de usuário ou de assistente que ficar
 * sem parte nenhuma sai inteira, porque mensagem vazia é a mesma recusa. Sem nada
 * a tirar, devolve o MESMO array — quem compara por referência não vê diferença.
 */
export function semBlocosDeTextoVazios(mensagens: ModelMessage[]): ModelMessage[] {
  let mudou = false;
  const saida: ModelMessage[] = [];
  for (const mensagem of mensagens) {
    if (mensagem.role !== 'user' && mensagem.role !== 'assistant') {
      saida.push(mensagem);
      continue;
    }
    if (typeof mensagem.content === 'string') {
      if (mensagem.content.trim() === '') {
        mudou = true;
        continue;
      }
      saida.push(mensagem);
      continue;
    }
    const partes = (mensagem.content as ReadonlyArray<{ type: string; text?: unknown }>).filter(
      (parte) => !(parte.type === 'text' && typeof parte.text === 'string' && parte.text.trim() === ''),
    );
    if (partes.length === mensagem.content.length) {
      saida.push(mensagem);
      continue;
    }
    mudou = true;
    if (partes.length > 0) saida.push({ ...mensagem, content: partes } as ModelMessage);
  }
  return mudou ? saida : mensagens;
}
