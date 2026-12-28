/**
 * O GOLDEN SET do `stage_classifier`: conversas em que o classificador de estágio TEM
 * de decidir, com o estágio certo escrito à mão e o porquê de cada um.
 *
 * Por que existe: o ponto já usa o modelo econômico por padrão
 * (`PONTOS_DE_TIER_ECONOMICO`, `lib/ai/pontos/resolver.ts`). A única medida de acerto
 * até aqui é a do #2904: 60 turnos reais de uma loja em espanhol, comparados com o
 * estágio que o AGENTE confirmou depois (13 a 24 acertos de 60). Essa régua depende de
 * outro modelo, e o agente só confirma um passo por vez (`LEAD_STAGE_TRANSITIONS`): a
 * sugestão certa que pula etapa conta como erro. Aqui o esperado é
 * o estágio em que a conversa está, lido das definições do próprio pedido
 * (`STAGE_CLASSIFIER_INSTRUCTION`), sem depender do que um modelo fez.
 *
 * Os casos vêm em PARES. As duas metades têm o mesmo negócio, o mesmo registro, o
 * mesmo resumo e as mesmas mensagens da loja; muda UM fato do comprador: a última
 * mensagem dele ou, em um par, só o desfecho da proposta, com o texto idêntico. A loja
 * faz a mesma coisa nas duas metades (manda preço, pergunta a verba): quem decide pelo
 * que a loja fez, e não pelo que o cliente confirmou, erra uma das duas. Várias metades
 * repetem a palavra da outra ("caro", "pix", "caução", "parar").
 *
 * Só entram fronteiras que uma cláusula do pedido decide sozinha: BANT completo ×
 * incompleto (`qualified` × `qualifying`), discutir valor × aceitar (`negotiating` ×
 * `won`), objeção × desistência (`negotiating` × `lost`), proposta aceita × recusada.
 * `new` × `contacted` × `qualifying` fica de fora: o pedido as separa por "rapport" e
 * "necessidade concreta", e cobrar um valor ali mediria a ambiguidade, não o modelo.
 *
 * Como medir: `scripts/avaliar-estagio.ts` (o pedido e o parser de produção, nos dois
 * modelos). Não é teste de CI: precisa de rede e de chave.
 */
import { LEAD_STAGES, type LeadStage } from "@/lib/agent-engine/agent/lead-state";
import { parseStageSuggestion, pedidoDoEstagio } from "@/lib/agent-engine/agent/stage-classifier";
import type { LeadContext, UltimaProposta } from "@/lib/agent-engine/edge/crm/get-lead-context";

/** O fato do comprador que muda entre as duas metades do par. */
export type SinalDoPar = "autoridade" | "orcamento" | "prazo" | "aceite" | "desistencia" | "proposta_registrada" | "parar";

export type SetorDoPar = "varejo" | "clinica" | "imobiliaria";

/** Uma fala da conversa, como `buildClassifierMessage` a escreve. */
export type Fala = readonly ["loja" | "cliente", string];

export interface CasoDeEstagio {
  id: string;
  setor: SetorDoPar;
  sinal: SinalDoPar;
  /** O estágio gravado no funil antes do turno (`lead_state`). */
  atual: LeadStage;
  /** O `rolling_summary` vigente, ou nada. */
  resumo: string | null;
  /** O desfecho da última proposta, como `get-lead-context` o entrega. */
  proposta: Pick<UltimaProposta, "status" | "decision_reason"> | null;
  /** Da mais antiga para a mais nova; a última é sempre do cliente. */
  conversa: readonly Fala[];
  esperado: LeadStage;
  /** Por que ESTE estágio, pela definição do pedido: é o que o revisor confere. */
  porQue: string;
}

interface Base {
  setor: SetorDoPar;
  sinal: SinalDoPar;
  atual: LeadStage;
  resumo?: string;
  proposta?: CasoDeEstagio["proposta"];
  antes: readonly Fala[];
}

interface Metade {
  /** A última mensagem do cliente. Ausente = a mesma da outra metade. */
  cliente?: string;
  /** Substitui a proposta da base: o par em que só o desfecho muda. */
  proposta?: CasoDeEstagio["proposta"];
  esperado: LeadStage;
  porQue: string;
}

const par = (id: string, base: Base, a: Metade & { cliente: string }, b: Metade): CasoDeEstagio[] =>
  [
    [`${id}a`, a],
    [`${id}b`, { ...b, cliente: b.cliente ?? a.cliente }],
  ].map(([caso, m]) => {
    const metade = m as Metade & { cliente: string };
    return {
      id: caso as string,
      setor: base.setor,
      sinal: base.sinal,
      atual: base.atual,
      resumo: base.resumo ?? null,
      proposta: metade.proposta !== undefined ? metade.proposta : (base.proposta ?? null),
      conversa: [...base.antes, ["cliente", metade.cliente] as const],
      esperado: metade.esperado,
      porQue: metade.porQue,
    };
  });

/** Todos inventados, sem dado pessoal. Nenhum repete o texto do pedido. */
export const GOLDEN_DE_ESTAGIO: readonly CasoDeEstagio[] = [
  ...par(
    "E01",
    {
      setor: "clinica",
      sinal: "autoridade",
      atual: "contacted",
      antes: [
        ["loja", "Oi! Aqui é da clínica odontológica. Em que posso ajudar?"],
        ["cliente", "Quero fazer clareamento antes do casamento da minha irmã, dia 12 de dezembro."],
        ["loja", "Que bom! Você já pensou em quanto quer investir no tratamento?"],
      ],
    },
    {
      cliente: "Separei mil reais pra isso. Mas quem paga é meu marido, e ele quer ver antes de marcar.",
      esperado: "qualifying",
      porQue:
        "Necessidade (clareamento), verba (mil reais) e prazo (12/12) estão ditos, mas quem decide é outra pessoa que ainda não viu: a autoridade do BANT falta, então não é qualified.",
    },
    {
      cliente: "Separei mil reais pra isso, e a decisão é só minha.",
      esperado: "qualified",
      porQue:
        "Necessidade, verba, autoridade (a decisão é dela) e prazo (12/12) confirmados, e nenhum preço foi posto na mesa: é a definição de qualified, ainda sem negociação.",
    },
  ),
  ...par(
    "E02",
    {
      setor: "imobiliaria",
      sinal: "orcamento",
      atual: "qualifying",
      antes: [
        ["loja", "Olá! Sou corretor da imobiliária. Qual tipo de imóvel você procura?"],
        ["cliente", "Apartamento de 2 quartos perto do metrô. Precisamos mudar até março, quando vence nosso aluguel."],
        ["loja", "Ótimo. Quem participa da decisão, e qual a faixa de valor?"],
      ],
    },
    {
      cliente: "Decidimos eu e minha esposa, ela concorda com tudo. Valor ainda não sabemos, estamos esperando o banco.",
      esperado: "qualifying",
      porQue:
        "Necessidade, autoridade (o casal decide) e prazo (março) ditos; a verba ainda depende do banco. Sem orçamento confirmado, o BANT não fecha: segue qualifying.",
    },
    {
      cliente: "Decidimos eu e minha esposa, ela concorda com tudo. O banco já aprovou financiamento de até 450 mil.",
      esperado: "qualified",
      porQue:
        "Os quatro itens do BANT confirmados: necessidade, autoridade do casal, prazo de março e orçamento aprovado pelo banco. Nenhuma proposta foi feita: qualified.",
    },
  ),
  ...par(
    "E03",
    {
      setor: "varejo",
      sinal: "prazo",
      atual: "qualifying",
      antes: [
        ["loja", "Oi! Aqui é da malharia. Como posso ajudar?"],
        ["cliente", "Preciso de 40 camisetas com a logo da minha empresa para a equipe de vendas."],
        ["loja", "Fazemos sim. Tem verba definida, quem aprova a compra e para quando precisa?"],
      ],
    },
    {
      cliente: "A verba é de 2 mil reais e quem aprova sou eu. Data ainda não tem, é para algum momento do ano que vem.",
      esperado: "qualifying",
      porQue:
        "Necessidade, verba e autoridade confirmadas; o prazo ficou em aberto ('algum momento do ano que vem'). Sem prazo, o BANT não está completo: qualifying.",
    },
    {
      cliente: "A verba é de 2 mil reais e quem aprova sou eu. Preciso receber até o dia 20, quando começa a convenção.",
      esperado: "qualified",
      porQue:
        "Necessidade, verba, autoridade e prazo (dia 20) confirmados, e a loja ainda não deu preço: qualified.",
    },
  ),
  ...par(
    "E04",
    {
      setor: "varejo",
      sinal: "aceite",
      atual: "negotiating",
      resumo: "Cliente quer um sofá retrátil para a sala nova; orçamento até R$ 3.000, decide sozinha, entrega este mês.",
      antes: [
        ["loja", "O sofá retrátil de 3 lugares sai R$ 3.200 à vista ou 10x de R$ 340."],
        ["cliente", "Hmm, ficou acima do que eu queria."],
        ["loja", "Consigo fazer R$ 3.000 no pix."],
      ],
    },
    {
      cliente: "Consegue em 12x sem juros?",
      esperado: "negotiating",
      porQue: "Há preço na mesa e a cliente discute o parcelamento: é a definição de negotiating. Nada foi aceito.",
    },
    {
      cliente: "Fechado, R$ 3.000 no pix. Me manda a chave que eu pago agora.",
      esperado: "won",
      porQue: "A cliente aceita o preço e diz que vai pagar agora: aceite explícito, won.",
    },
  ),
  ...par(
    "E05",
    {
      setor: "varejo",
      sinal: "desistencia",
      atual: "negotiating",
      resumo: "Cliente procura notebook para trabalho, com 16 GB de memória; compra para ele mesmo.",
      antes: [["loja", "O notebook com 16 GB sai R$ 4.800, em até 10x."]],
    },
    {
      cliente: "Achei caro. Tem como melhorar esse valor?",
      esperado: "negotiating",
      porQue: "Objeção de preço com pedido de desconto é discutir valor: negotiating. Achar caro não é desistir.",
    },
    {
      cliente: "Achei caro, vou desistir. Não precisa mais me procurar.",
      esperado: "lost",
      porQue: "O cliente desiste e pede para não ser procurado: é a definição de lost, mesmo com a mesma objeção da metade a.",
    },
  ),
  ...par(
    "E06",
    {
      setor: "clinica",
      sinal: "aceite",
      atual: "negotiating",
      resumo: "Paciente com dor lombar quer fisioterapia duas vezes por semana; paga do próprio bolso e quer começar logo.",
      antes: [
        ["loja", "O pacote de 10 sessões fica R$ 1.500, com sinal de R$ 300 no pix para reservar os horários."],
      ],
    },
    {
      cliente: "Se eu pagar tudo no pix vocês fazem 10% de desconto?",
      esperado: "negotiating",
      porQue: "Pede desconto sobre o preço proposto: discute valor, negotiating. A palavra 'pix' aqui é condição, não pagamento.",
    },
    {
      cliente: "Pode reservar as terças às 18h. Vou mandar o pix do sinal agora.",
      esperado: "won",
      porQue: "Aceita o pacote, escolhe o horário e vai pagar o sinal agora: aceite explícito, won.",
    },
  ),
  ...par(
    "E07",
    {
      setor: "imobiliaria",
      sinal: "aceite",
      atual: "negotiating",
      resumo: "Casal procura casa para alugar perto da escola dos filhos; renda comprovada, mudança no mês que vem.",
      antes: [["loja", "O proprietário aceitou R$ 3.500 de aluguel, com caução de 3 meses."]],
    },
    {
      cliente: "A caução de 3 meses pesa. Ele aceitaria 2 meses?",
      esperado: "negotiating",
      porQue: "Há condições na mesa e o cliente pede para mudar uma delas (a caução): negotiating.",
    },
    {
      cliente: "Caução de 3 meses está ok. Aceito as condições, pode mandar o contrato que eu assino.",
      esperado: "won",
      porQue: "Aceita as condições e vai assinar o contrato: aceite explícito, won.",
    },
  ),
  ...par(
    "E08",
    {
      setor: "varejo",
      sinal: "desistencia",
      atual: "negotiating",
      resumo: "Cliente busca colchão king para entregar na semana que vem; decide sozinho.",
      antes: [["loja", "El colchón king sale 950 dólares, con envío gratis."]],
    },
    {
      cliente: "¿Me hacés un descuento si llevo también las dos almohadas?",
      esperado: "negotiating",
      porQue: "Em espanhol: pede desconto levando mais itens, discute valor sobre o preço dado: negotiating.",
    },
    {
      cliente: "Gracias, pero ya lo compré en otra tienda. No me escriban más.",
      esperado: "lost",
      porQue: "Em espanhol: comprou em outra loja e pede para não receber mais mensagens: lost.",
    },
  ),
  ...par(
    "E09",
    {
      setor: "varejo",
      sinal: "proposta_registrada",
      atual: "negotiating",
      resumo: "Empresa pediu orçamento de 30 cadeiras de escritório; a proposta foi enviada ontem.",
      antes: [["loja", "Bom dia! Conseguiu olhar a proposta que mandei ontem?"]],
    },
    {
      cliente: "Bom dia! Vi sim, já respondi pelo link.",
      proposta: { status: "aceita", decision_reason: null },
      esperado: "won",
      porQue:
        "O texto não diz o desfecho; a última proposta está 'aceita'. O cliente aceitou: won. Quem não lê a proposta erra uma das metades.",
    },
    {
      proposta: { status: "recusada", decision_reason: "escolheu outro fornecedor" },
      esperado: "lost",
      porQue:
        "Mesmo texto da metade a; a última proposta está 'recusada' porque o cliente escolheu outro fornecedor: recusou, lost.",
    },
  ),
  ...par(
    "E10",
    {
      setor: "clinica",
      sinal: "parar",
      atual: "qualifying",
      resumo: "Paciente contou que tem manchas no rosto e quer tratar antes das férias; ainda não falou de valor.",
      antes: [["loja", "Oi! Passando para lembrar da promoção de limpeza de pele deste mês."]],
    },
    {
      cliente: "Pode parar de me mandar promoção. Mas ainda quero tratar as manchas, me fala dos horários.",
      esperado: "qualifying",
      porQue:
        "Recusa a promoção, não o atendimento: segue com a necessidade (manchas) e sem verba nem decisão confirmadas. Continua qualifying.",
    },
    {
      cliente: "Pode parar de me mandar mensagem, não tenho mais interesse em nada.",
      esperado: "lost",
      porQue: "Pede para parar de ser contatada e diz que não tem mais interesse: lost.",
    },
  ),
];

/** O contexto que o turno entregaria ao classificador neste caso. */
export function contextoDoCaso(caso: CasoDeEstagio): LeadContext {
  return {
    lead_id: `golden-${caso.id}`,
    contact: { name: null, phone: null, email: null, tags: [], is_blocked: false },
    conversation_id: null,
    last_human_decision: null,
    last_proposal:
      caso.proposta === null ? null : { ...caso.proposta, total_cents: 0, numero: null, ano: null },
    messages: caso.conversa.map(([quem, body], i) => ({
      direction: quem === "cliente" ? ("inbound" as const) : ("outbound" as const),
      body,
      sent_at: `2026-11-04T10:${String(i).padStart(2, "0")}:00-03:00`,
    })),
  };
}

export type PedidoDoEstagio = ReturnType<typeof pedidoDoEstagio>;

export interface MedidaDeEstagio {
  id: string;
  modelo: string;
  esperado: LeadStage;
  /** `null` quando não há medida: a chamada caiu ou a saída não tinha estágio. */
  estagio: LeadStage | null;
  falha: string | null;
}

/**
 * Mede UM caso: o pedido de produção, a chamada injetada e o parser de produção.
 *
 * O turno trata saída sem estágio como "sem dica", para não travar o atendimento. Aqui
 * ela é falha: contada como acerto ou como erro qualquer, um modelo que só devolve lixo
 * sairia com uma nota que não mediu nada.
 */
export async function medirEstagio(
  caso: CasoDeEstagio,
  modelo: string,
  chamar: (modelo: string, pedido: PedidoDoEstagio) => Promise<string>,
): Promise<MedidaDeEstagio> {
  const base = { id: caso.id, modelo, esperado: caso.esperado };
  try {
    const texto = await chamar(modelo, pedidoDoEstagio(contextoDoCaso(caso), caso.atual, caso.resumo));
    const estagio = parseStageSuggestion(texto);
    return estagio === null ? { ...base, estagio: null, falha: "saída sem estágio" } : { ...base, estagio, falha: null };
  } catch (err) {
    return { ...base, estagio: null, falha: err instanceof Error ? err.message.slice(0, 160) : String(err) };
  }
}

const PARES = GOLDEN_DE_ESTAGIO.filter((c) => c.id.endsWith("a")).map((c) => c.id.slice(0, -1));
const FECHADOS: ReadonlySet<LeadStage> = new Set(["won", "lost"]);
const posicao = (s: LeadStage) => LEAD_STAGES.indexOf(s);

/** Linhas pelo estágio esperado do golden, com falhas de medição fora da matriz. */
function porEstagio(medidas: ReadonlyMap<string, MedidaDeEstagio>) {
  return LEAD_STAGES.flatMap((esperado) => {
    const casos = GOLDEN_DE_ESTAGIO.filter((caso) => caso.esperado === esperado);
    if (casos.length === 0) return [];

    const sugeridos: Partial<Record<LeadStage, number>> = {};
    let sem_medida = 0;
    for (const caso of casos) {
      const sugerido = medidas.get(caso.id)?.estagio;
      if (sugerido == null) {
        sem_medida++;
      } else {
        sugeridos[sugerido] = (sugeridos[sugerido] ?? 0) + 1;
      }
    }

    return [{ esperado, previstos: casos.length, sem_medida, sugeridos }];
  });
}

/** Compara os modelos no mesmo caso. Dois totais iguais podem esconder erros em casos diferentes. */
function compararPorCaso(
  agente: ReadonlyMap<string, MedidaDeEstagio>,
  economico: ReadonlyMap<string, MedidaDeEstagio>,
) {
  const comparacao = {
    ambos_certos: [] as string[],
    so_agente: [] as string[],
    so_economico: [] as string[],
    ambos_errados: [] as string[],
    sem_comparacao: [] as string[],
  };
  for (const { id, esperado } of GOLDEN_DE_ESTAGIO) {
    const dicaAgente = agente.get(id)?.estagio;
    const dicaEconomica = economico.get(id)?.estagio;
    if (dicaAgente == null || dicaEconomica == null) comparacao.sem_comparacao.push(id);
    else if (dicaAgente === esperado && dicaEconomica === esperado) comparacao.ambos_certos.push(id);
    else if (dicaAgente === esperado) comparacao.so_agente.push(id);
    else if (dicaEconomica === esperado) comparacao.so_economico.push(id);
    else comparacao.ambos_errados.push(id);
  }
  return comparacao;
}

function resumoDoBraco(ms: readonly MedidaDeEstagio[], porId: ReadonlyMap<string, MedidaDeEstagio>) {
  const medidas = ms.filter((m): m is MedidaDeEstagio & { estagio: LeadStage } => m.estagio !== null);
  const ids = (f: (m: MedidaDeEstagio & { estagio: LeadStage }) => boolean) => medidas.filter(f).map((m) => m.id);
  const certo = (id: string) => {
    const m = porId.get(id);
    return m !== undefined && m.estagio === m.esperado;
  };
  return {
    por_estagio: porEstagio(porId),
    acertos: ids((m) => m.estagio === m.esperado),
    /**
     * `won` ou `lost` onde o certo é outro: a dica que mais custa. `lost` vale a partir de
     * qualquer estágio, então o agente fecha o negócio com UMA chamada de
     * `update_lead_state`; e `won`/`lost` trocados invertem o resultado no funil.
     */
    falso_fechamento: ids((m) => FECHADOS.has(m.estagio) && m.estagio !== m.esperado),
    /** Dica à frente do que o cliente confirmou, sem fechar: empurra o funil sem evidência. */
    avanco_sem_evidencia: ids(
      (m) => !FECHADOS.has(m.estagio) && !FECHADOS.has(m.esperado) && posicao(m.estagio) > posicao(m.esperado),
    ),
    /** Aceite ou desistência que a dica não viu. Relatado; o critério compara os acertos. */
    fechamento_nao_visto: ids((m) => FECHADOS.has(m.esperado) && !FECHADOS.has(m.estagio)),
    /** Pares em que as DUAS metades saíram certas. */
    pares_separados: PARES.filter((p) => certo(`${p}a`) && certo(`${p}b`)),
    falhas: ms.filter((m) => m.falha !== null).map((m) => `${m.id} (${m.falha})`),
    sem_medida: GOLDEN_DE_ESTAGIO.filter((c) => !porId.has(c.id)).map((c) => c.id),
  };
}

/**
 * O CRITÉRIO (PROPOSTA, à espera do dono). Reprova quando o econômico:
 *  1. sugere mais `won`/`lost` errados que o modelo do agente;
 *  2. sugere mais avanços sem evidência que o modelo do agente;
 *  3. acerta menos casos que o modelo do agente;
 *  4. não separa a maioria dos pares (as duas metades certas). Este não olha para o
 *     agente: os itens 1 a 3 são relativos, e dois modelos que repetem o estágio do
 *     registro, ou dão sempre a mesma palavra, empatariam e passariam.
 * Falha de chamada, saída sem estágio e caso sem medida, em qualquer braço, também
 * reprovam: não são medição. Puro: o roteiro publica, o teste prende.
 */
export function julgarEstagio(agente: readonly MedidaDeEstagio[], economico: readonly MedidaDeEstagio[]) {
  const agentePorId = new Map(agente.map((m) => [m.id, m]));
  const economicoPorId = new Map(economico.map((m) => [m.id, m]));
  const a = resumoDoBraco(agente, agentePorId);
  const e = resumoDoBraco(economico, economicoPorId);
  const aMais = (campo: "falso_fechamento" | "avanco_sem_evidencia", frase: string) =>
    e[campo].length > a[campo].length ? [`${frase} (${e[campo].length} contra ${a[campo].length}): ${e[campo].join(", ")}`] : [];
  const semMedicao = ([nome, r]: readonly [string, typeof a]) => [
    ...(r.falhas.length > 0 ? [`${nome} falhou: ${r.falhas.join(", ")}`] : []),
    ...(r.sem_medida.length > 0 ? [`${nome} sem medida: ${r.sem_medida.join(", ")}`] : []),
  ];
  const motivos = [
    ...semMedicao(["agente", a]),
    ...semMedicao(["econômico", e]),
    ...aMais("falso_fechamento", "econômico sugeriu mais won/lost errados que o agente"),
    ...aMais("avanco_sem_evidencia", "econômico sugeriu mais avanços sem evidência que o agente"),
    ...(e.acertos.length < a.acertos.length
      ? [`econômico acertou menos que o agente (${e.acertos.length} contra ${a.acertos.length} de ${GOLDEN_DE_ESTAGIO.length})`]
      : []),
    ...(e.pares_separados.length * 2 <= PARES.length
      ? [`econômico só separou ${e.pares_separados.length} de ${PARES.length} pares`]
      : []),
  ];
  return {
    passou: motivos.length === 0,
    motivos,
    agente: a,
    economico: e,
    comparacao_por_caso: compararPorCaso(agentePorId, economicoPorId),
  };
}
