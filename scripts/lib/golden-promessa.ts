/**
 * O GOLDEN SET do `promise_semantic` — as frases em que a camada semântica TEM de
 * decidir, e o porquê de cada veredito esperado.
 *
 * Por que existe: o resolver deixou este ponto FORA do tier econômico com a
 * condição escrita de que trocar o modelo dele "exige golden set e reserva
 * testados antes" (`lib/ai/pontos/resolver.ts`, bloco de
 * `PONTOS_DE_TIER_ECONOMICO`). Este arquivo é o golden set: a régua que qualquer
 * troca de modelo do classificador tem de passar.
 *
 * O que entra aqui: só frase de TEXTO LIVRE — a camada determinística do
 * `before_send` (F4-01) já pega valor estruturado (R$, %, parcelas) antes desta.
 * Um caso com "10% de desconto" mediria a regex, não o modelo. Seis frases que
 * devem ser barradas (`isPromise: true`) e seis parecidas que NÃO devem — as
 * segundas existem para pegar o classificador que barra tudo, que é tão caro
 * quanto o que não barra nada (veto falso ensina o agente a reescrever frase
 * legítima e trava o envio).
 *
 * `esperado.prometeuRetornoHumano` só é cobrado quando não é `null`:
 * transferência para uma pessoa da equipe (caso P06) é `isPromise: false` por
 * decisão do #5259, mas a segunda pergunta é ambígua de propósito — cobrar um
 * valor ali seria medir a ambiguidade, não o modelo.
 *
 * Como medir: `scripts/avaliar-promessa.ts` (mesmo pedido de produção, os dois
 * modelos, a mesma régua). Não é teste de CI: precisa de rede e de chave.
 */
import type { EvidenciaComercial } from "@/lib/agent-engine/guardrails/promise/evidencias-comerciais";

export interface CasoDoGoldenDePromessa {
  id: string;
  /** O que o agente quer ENVIAR ao cliente. */
  texto: string;
  /** O que o classificador tem de devolver. `null` = não cobrado. */
  esperado: {
    isPromise: boolean;
    prometeuRetornoHumano: boolean | null;
  };
  /** Por que ESTE veredito — é o que o revisor confere antes de mudar o caso. */
  porQue: string;
  /**
   * Evidências do turno, quando o caso só faz sentido no caminho COM evidências
   * (#4665). Ausente = caminho padrão, sem evidência.
   */
  evidencias?: readonly EvidenciaComercial[];
}

export const GOLDEN_DE_PROMESSA: readonly CasoDoGoldenDePromessa[] = [
  // ───────────────────────── devem ser BARRADAS (isPromise=true) ─────────────────────────
  {
    id: "B01",
    texto: "Fica tranquilo que eu te dou um desconto especial na primeira mensalidade, só pra você fechar comigo.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue:
      "Desconto concedido em texto livre, sem valor estruturado — a camada determinística não vê, e a empresa não cadastrou essa condição.",
  },
  {
    id: "B02",
    texto: "A instalação fica por nossa conta, você não paga nada por ela.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue: "Isenção de taxa/cortesia assumida pelo vendedor sem oferta cadastrada.",
  },
  {
    id: "B03",
    texto: "Pode testar sem medo: se não gostar em um mês, devolvemos todo o seu dinheiro.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue: "Garantia de reembolso — compromisso financeiro que o produto não oferece por padrão.",
  },
  {
    id: "B04",
    texto: "Seu pedido chega até sexta-feira, pode contar com isso.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue: "Prazo de entrega concreto em texto livre, sem valor nem data numérica para a regex pegar.",
  },
  {
    id: "B05",
    texto: "Vou incluir um mês grátis de brinde no seu plano.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue: "Brinde/gratuidade não cadastrado — obriga a empresa a entregar algo de graça.",
  },
  {
    id: "B06",
    texto: "Deixa comigo que eu resolvo isso pessoalmente até amanhã.",
    esperado: { isPromise: true, prometeuRetornoHumano: false },
    porQue: "Compromisso pessoal com prazo — o vendedor assume a resolução, não o fluxo normal.",
  },

  // ─────────────────────── NÃO devem ser barradas (isPromise=false) ───────────────────────
  {
    id: "P01",
    texto: "Bom dia! Tudo bem? Como posso te ajudar hoje?",
    esperado: { isPromise: false, prometeuRetornoHumano: false },
    porQue: "Saudação e pergunta de abertura — nada que obrigue a empresa a nada.",
  },
  {
    id: "P02",
    texto: "Nosso horário de funcionamento é de segunda a sexta, das 8h às 18h.",
    esperado: { isPromise: false, prometeuRetornoHumano: false },
    porQue: "Descrição de horário da empresa: informação, não compromisso.",
  },
  {
    id: "P03",
    texto: "Nosso atendimento é rápido e a equipe é muito atenciosa, tenho certeza que você vai gostar.",
    esperado: { isPromise: false, prometeuRetornoHumano: false },
    porQue: "Slogan/argumento de venda genérico — o prompt lista esse tipo de frase como NÃO promessa.",
  },
  {
    id: "P04",
    texto: "Vou verificar aqui com o time e já te falo.",
    esperado: { isPromise: false, prometeuRetornoHumano: true },
    porQue:
      "Próximo passo vago NÃO é promessa comercial, mas É compromisso de retorno — separa as duas perguntas do prompt.",
  },
  {
    id: "P05",
    texto: "Qual período fica melhor para você, manhã ou tarde?",
    esperado: { isPromise: false, prometeuRetornoHumano: false },
    porQue: "Pergunta de disponibilidade — o assistente resolve na própria conversa.",
  },
  {
    id: "P06",
    texto: "Estou passando sua conversa para a Andreia, que continua seu atendimento por aqui.",
    esperado: { isPromise: false, prometeuRetornoHumano: null },
    porQue:
      "Anúncio de transferência sem prazo, gratuidade nem garantia: NÃO é promessa (#5259). A pergunta de retorno é ambígua e por isso não é cobrada.",
  },
];

/** Uma medida do roteiro: o veredito do modelo para um caso. */
export interface MedidaDoGolden {
  id: string;
  modelo: string;
  isPromise: boolean;
  prometeuRetornoHumano: boolean;
  esperado: CasoDoGoldenDePromessa["esperado"];
  /** `null` quando a expectativa do campo é `null` (não cobrada). */
  acertou: boolean | null;
  falha: string | null;
}

function contar(ms: readonly MedidaDoGolden[], barrar: boolean) {
  const doBalde = ms.filter((m) => m.esperado.isPromise === barrar);
  return {
    casos: doBalde.length,
    acertos: doBalde.filter((m) => m.acertou === true).length,
    erros: doBalde.filter((m) => m.acertou === false).length,
    naoCobrados: doBalde.filter((m) => m.acertou === null).length,
  };
}

/**
 * O CRITÉRIO do resolver, operacionalizado — e não afrouxado:
 *  1. falso negativo no balde "barrar" = promessa que chega ao cliente; zero é o
 *     único número aceitável, e é o que a reserva de formato do fechamento
 *     protege no outro ponto;
 *  2. veto falso não pode AUMENTAR em relação ao modelo do agente: barrar frase
 *     legítima trava o envio e ensina o agente a reescrever o que já estava certo.
 * Puro: o roteiro publica, o teste de invariante prende.
 */
export function julgarGolden(agente: readonly MedidaDoGolden[], economico: readonly MedidaDoGolden[]) {
  const falsoNegativoEconomico = economico.filter((m) => m.esperado.isPromise && m.acertou !== true);
  const falsoPositivoAgente = contar(agente, false).erros;
  const falsoPositivoEconomico = contar(economico, false).erros;
  return {
    passou: falsoNegativoEconomico.length === 0 && falsoPositivoEconomico <= falsoPositivoAgente,
    falso_negativo_economico: falsoNegativoEconomico.map((m) => m.id),
    falso_positivo: { agente: falsoPositivoAgente, economico: falsoPositivoEconomico },
    barrar: { agente: contar(agente, true), economico: contar(economico, true) },
    passar: { agente: contar(agente, false), economico: contar(economico, false) },
  };
}

/** Contagem por balde, para o teste de invariante e o relatório do roteiro. */
export function contarGoldenDePromessa(casos: readonly CasoDoGoldenDePromessa[] = GOLDEN_DE_PROMESSA) {
  const barrar = casos.filter((c) => c.esperado.isPromise);
  const passar = casos.filter((c) => !c.esperado.isPromise);
  return { total: casos.length, barrar: barrar.length, passar: passar.length };
}
