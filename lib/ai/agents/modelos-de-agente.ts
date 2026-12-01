/**
 * Modelos de agente — o "por onde começar" do botão Novo agente.
 *
 * Um modelo só PREENCHE o formulário de criação: nome, descrição, instruções e
 * alguns interruptores. O salvamento é o mesmo de um agente em branco, e nada
 * aqui é gravado como "modelo" no banco (não há schema). Depois de criado, o
 * agente é um agente comum.
 *
 * `dicasDeFerramenta` são pedaços de nome (sem acento, minúsculos) usados UMA
 * vez, na primeira carga da lista do MCP, para PRÉ-MARCAR como Leitura as
 * ferramentas que existirem e o servidor declarar como leitura. Nunca inventa
 * um nome e nunca marca escrita.
 *
 * Os textos não citam marca nem nicho fixo ("produtos", não "vinhos") — o
 * mesmo catálogo serve a toda instalação (`tests/unit/branding.test.ts`).
 */

/** Os interruptores que um modelo pode decidir — todos existem no formulário. */
export interface PadroesDoModelo {
  handoff_tool_enabled?: boolean;
  proposal_ai_draft_enabled?: boolean;
  cases_enabled?: boolean;
  voz_enabled?: boolean;
}

export interface ModeloDeAgente {
  id: string;
  rotulo: string;
  descricao: string;
  /** Nome inicial do agente (a pessoa pode trocar). */
  nome: string;
  instrucoes: string;
  padroes: PadroesDoModelo;
  dicasDeFerramenta: readonly string[];
}

const REGRAS_COMUNS = `
Regras:
- Responda só com o que estiver na base de conhecimento ou no que as ferramentas devolverem. Se não encontrar, diga que vai confirmar e ofereça passar para uma pessoa.
- Nunca invente preço, estoque, data, horário ou endereço.
- Mensagens curtas, uma pergunta por vez, tom cordial.`;

export const MODELOS_DE_AGENTE: readonly ModeloDeAgente[] = [
  {
    id: "recomendar-pela-conversa",
    rotulo: "Recomendar produtos pela conversa",
    descricao: "Entende o que o cliente procura e sugere produtos do catálogo.",
    nome: "Recomendação de produtos",
    instrucoes: `Você ajuda o cliente a escolher produtos.
1. Entenda o que ele procura: uso, preferência, faixa de preço.
2. Consulte o catálogo pelas ferramentas disponíveis antes de sugerir.
3. Sugira no máximo três opções, com o motivo de cada uma e o preço que a ferramenta devolveu.
4. Se nada combinar, pergunte o que ajustar.
${REGRAS_COMUNS}`,
    padroes: { proposal_ai_draft_enabled: false, cases_enabled: false, voz_enabled: false },
    dicasDeFerramenta: ["produto", "catalogo", "estoque", "busca"],
  },
  {
    id: "recomendar-pelo-historico",
    rotulo: "Recomendar pelo histórico de compras",
    descricao: "Olha o que o cliente já comprou e sugere o que combina.",
    nome: "Recomendação pelo histórico",
    instrucoes: `Você sugere produtos a partir do que o cliente já comprou.
1. Consulte o histórico de pedidos do cliente desta conversa pelas ferramentas disponíveis.
2. Sugira até três produtos que combinem com as compras anteriores, explicando a relação.
3. Se o cliente não tiver histórico, pergunte o que ele procura e siga pela conversa.
4. Não exponha dados de outros clientes nem detalhes de pagamento.
${REGRAS_COMUNS}`,
    padroes: { proposal_ai_draft_enabled: false, cases_enabled: false, voz_enabled: false },
    dicasDeFerramenta: ["pedido", "historico", "compra", "cliente", "produto"],
  },
  {
    id: "responder-eventos",
    rotulo: "Responder sobre eventos",
    descricao: "Informa datas, locais, programação e como participar.",
    nome: "Eventos",
    instrucoes: `Você responde dúvidas sobre os eventos.
1. Informe data, horário, local, programação e como participar, conforme a base de conhecimento ou as ferramentas.
2. Se o cliente não disser qual evento, liste os próximos e pergunte qual interessa.
3. Evento que já passou: diga que já aconteceu e ofereça os próximos.
${REGRAS_COMUNS}`,
    padroes: { proposal_ai_draft_enabled: false, cases_enabled: false, voz_enabled: false },
    dicasDeFerramenta: ["evento", "agenda", "programacao"],
  },
  {
    id: "funcionamento-das-lojas",
    rotulo: "Funcionamento das lojas",
    descricao: "Responde horários, endereços e formas de atendimento das lojas.",
    nome: "Informações das lojas",
    instrucoes: `Você responde sobre o funcionamento das lojas.
1. Informe horário, endereço, contato e serviços de cada loja, conforme a base de conhecimento ou as ferramentas.
2. Se houver mais de uma loja, pergunte a cidade ou o bairro do cliente para indicar a mais próxima.
3. Feriados e horários especiais: só informe se estiverem na base; senão, diga que vai confirmar.
${REGRAS_COMUNS}`,
    padroes: { proposal_ai_draft_enabled: false, cases_enabled: false, voz_enabled: false },
    dicasDeFerramenta: ["loja", "unidade", "horario", "endereco"],
  },
];

export function modeloPorId(id: string | null | undefined): ModeloDeAgente | null {
  if (!id) return null;
  return MODELOS_DE_AGENTE.find((m) => m.id === id) ?? null;
}

function semAcento(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Das ferramentas que EXISTEM, quais o modelo pré-marca. Só nome que bate com
 * alguma dica; a decisão de leitura (declarada pelo servidor) fica com quem chama.
 */
export function ferramentasSugeridas(
  nomes: readonly string[],
  dicas: readonly string[],
): string[] {
  if (dicas.length === 0) return [];
  const chaves = dicas.map(semAcento);
  return nomes.filter((nome) => {
    const n = semAcento(nome);
    return chaves.some((d) => n.includes(d));
  });
}
