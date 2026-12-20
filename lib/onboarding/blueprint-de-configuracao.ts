/**
 * O BLUEPRINT DE CONFIGURAÇÃO DO ONBOARDING (issue #1941, primeira fatia).
 *
 * ─── O recorte ──────────────────────────────────────────────────────────────
 *
 * A issue pede uma camada contínua de configuração assistida: ler o estado,
 * propor, revisar, aplicar e auditar. A fundação de BLUEPRINTS já existe desde
 * a #1995 (`lib/templates/blueprint.ts` e `lib/templates/blueprint-de-funis.ts`),
 * com o tipo `respostas_rapidas` atravessando o mesmo envelope e a aplicação
 * transacional `fn_importar_blueprint_de_respostas_rapidas`.
 *
 * Esta fatia usa exatamente essa fundação e entrega o MENOR passo com valor
 * visível: um blueprint de respostas rápidas configurável, escolhido pelo que
 * o dono contou no primeiro passo e EDITÁVEL antes de aplicar — o mesmo padrão
 * do passo do funil (proposta na tela → pessoa revisa → grava o que viu).
 *
 * O que fica para as fatias seguintes (declarado no PR):
 *   - diagnóstico/lacunas da organização;
 *   - uso de IA para adaptar os textos (aqui o catálogo é determinístico);
 *   - outros tipos de blueprint (automação, follow-up, agente);
 *   - tela contínua fora do onboarding.
 *
 * ─── Por que respostas rápidas ─────────────────────────────────────────────
 *
 * É a entidade de configuração cuja aplicação aditiva já está resolvida:
 *  - a RPC existente só aplica quando a organização ainda não tem nenhuma
 *    resposta compartilhada, então o blueprint nunca sobrescreve o que existe;
 *  - item sem texto (áudio) não viaja, por construção;
 *  - nada de dado pessoal, credencial ou conexão entra no arquivo.
 */

import { chaveDeNome } from "@/lib/leads/stage-editing";

/** Uma resposta rápida do blueprint, na forma que a tela edita. */
export interface RespostaDoBlueprint {
  titulo: string;
  corpo: string;
  atalho: string | null;
}

/** Um blueprint configurável: id de origem + as respostas propostas. */
export interface BlueprintDeConfiguracao {
  id: string;
  /** Como o dono reconhece o próprio negócio nesta lista. */
  comoSeApresenta: string;
  respostas: RespostaDoBlueprint[];
}

/** A proposta que viaja da tela para a action — só o que será aplicado. */
export interface BlueprintProposto {
  id: string;
  respostas: RespostaDoBlueprint[];
}

/** Os mesmos tetos do contrato de resposta rápida (`lib/schemas/templates.ts`). */
export const LIMITE_DO_TITULO = 80;
export const LIMITE_DO_CORPO = 4096;
export const LIMITE_DO_ATALHO = 40;
/** Teto deste passo: uma lista inicial não é catálogo inteiro. */
export const MAXIMO_DE_RESPOSTAS = 20;

export const BLUEPRINTS: readonly BlueprintDeConfiguracao[] = [
  {
    id: "clinica",
    comoSeApresenta: "Clínica, consultório ou salão",
    respostas: [
      {
        titulo: "Confirmar horário",
        corpo:
          "Olá! Passando para confirmar o seu horário. Pode responder SIM para confirmar ou remarcar, se precisar.",
        atalho: "confirmar",
      },
      {
        titulo: "Endereço e horários",
        corpo:
          "Posso te enviar o endereço e os horários de atendimento. Qual dia fica melhor para você?",
        atalho: "endereco",
      },
      {
        titulo: "Lembrete da consulta",
        corpo:
          "Lembrete do seu horário marcado. Chegue com alguns minutos de antecedência e avise se não puder comparecer.",
        atalho: "lembrete",
      },
    ],
  },
  {
    id: "imobiliaria",
    comoSeApresenta: "Imobiliária ou corretor",
    respostas: [
      {
        titulo: "Agendar visita",
        corpo:
          "Posso agendar uma visita ao imóvel. Me diga o melhor dia e período, que eu confirmo com o corretor.",
        atalho: "visita",
      },
      {
        titulo: "Documentos para locação",
        corpo:
          "Para seguir com a locação, vou te enviar a lista de documentos necessários. Assim que tiver tudo em mãos, damos andamento.",
        atalho: "documentos",
      },
      {
        titulo: "Falar com o corretor",
        corpo:
          "Vou chamar o corretor responsável para falar com você. Ele continua o atendimento por aqui mesmo.",
        atalho: "corretor",
      },
    ],
  },
  {
    id: "servicos",
    comoSeApresenta: "Serviços, agência ou obra",
    respostas: [
      {
        titulo: "Pedir detalhes do orçamento",
        corpo:
          "Para preparar um orçamento preciso, me conte o que você precisa, onde é o serviço e o prazo desejado.",
        atalho: "orcamento",
      },
      {
        titulo: "Prazo do orçamento",
        corpo:
          "Seu orçamento fica pronto em até dois dias úteis depois que recebermos os detalhes do serviço.",
        atalho: "prazo",
      },
      {
        titulo: "Agendar visita técnica",
        corpo:
          "Posso agendar uma visita técnica para avaliar o local. Qual dia e horário funcionam para você?",
        atalho: "visita",
      },
    ],
  },
  {
    id: "curso",
    comoSeApresenta: "Curso, mentoria ou infoproduto",
    respostas: [
      {
        titulo: "Link da inscrição",
        corpo:
          "Te envio o link da inscrição por aqui. Se ficar alguma dúvida no preenchimento, é só responder esta mensagem.",
        atalho: "inscricao",
      },
      {
        titulo: "Dúvidas sobre o curso",
        corpo:
          "Pode perguntar sobre o conteúdo, a duração e o formato do curso. Eu respondo com o que está na programação oficial.",
        atalho: "duvidas",
      },
      {
        titulo: "Falar com a equipe",
        corpo:
          "Vou chamar uma pessoa da equipe para falar com você. Ela continua o atendimento por aqui.",
        atalho: "equipe",
      },
    ],
  },
  {
    id: "loja",
    comoSeApresenta: "Loja — online ou de rua",
    respostas: [
      {
        titulo: "Enviar catálogo",
        corpo:
          "Posso te enviar o catálogo com os produtos e os preços. Me diga qual categoria você procura.",
        atalho: "catalogo",
      },
      {
        titulo: "Formas de pagamento",
        corpo:
          "Aceitamos as formas de pagamento combinadas com a loja. Me diga qual prefere, que eu confirmo as condições.",
        atalho: "pagamento",
      },
      {
        titulo: "Prazo de entrega",
        corpo:
          "O prazo de entrega depende da sua região e do produto escolhido. Me informe o CEP para eu confirmar.",
        atalho: "entrega",
      },
    ],
  },
  {
    id: "generico",
    comoSeApresenta: "Outro tipo de negócio",
    respostas: [
      {
        titulo: "Primeiro atendimento",
        corpo:
          "Olá! Obrigado pelo contato. Me conte em poucas palavras o que você procura, que eu já te ajudo.",
        atalho: "atendimento",
      },
      {
        titulo: "Perguntas frequentes",
        corpo:
          "Posso esclarecer as dúvidas mais comuns sobre atendimento, prazos e valores. O que você gostaria de saber?",
        atalho: "faq",
      },
      {
        titulo: "Falar com uma pessoa",
        corpo:
          "Vou chamar alguém da equipe para falar com você. O atendimento continua por aqui mesmo.",
        atalho: "pessoa",
      },
    ],
  },
] as const;

/** O último recurso — uma constante, nunca `BLUEPRINTS[0]`, como nos pacotes de funil. */
export const BLUEPRINT_PADRAO: BlueprintDeConfiguracao =
  BLUEPRINTS.find((p) => p.id === "generico") ??
  (() => {
    throw new Error("BLUEPRINTS sem o blueprint genérico — ele é o último recurso deste passo");
  })();

/** Palavras que o próprio dono usaria, na mesma régua dos pacotes de funil. */
const PISTAS: Record<string, RegExp> = {
  clinica:
    /\b(cl[ií]nic|consult[óo]ri|dentist|odonto|m[ée]dic|terapeut|psic[óo]log|fisioterap|est[ée]tic|sal[ãa]o|barbear|petshop|veterin[áa]ri|nutricion)/i,
  imobiliaria: /\b(imobili[áa]ri|corret|im[óo]ve|apartament|alugu[ée]|loteament|terren)/i,
  servicos:
    /\b(ag[êe]nci|consultori|advocac|advogad|contabil|arquitet|engenhar|reform|obra|marcenar|servi[çc]o|manuten[çc]|instala[çc])/i,
  curso: /\b(curso|mentori|infoprodut|aula|treinament|workshop|escola|ensino|coach)/i,
  loja: /\b(loja|e-?commerce|revend|distribuidor|atacad|varej|vend[oa] produt|boutique|moda)/i,
};

/** O blueprint cujo vocabulário mais se parece com o do negócio. */
export function escolherBlueprintPorTexto(texto: string): BlueprintDeConfiguracao {
  for (const [id, pista] of Object.entries(PISTAS)) {
    if (pista.test(texto)) {
      const encontrado = BLUEPRINTS.find((b) => b.id === id);
      if (encontrado) return encontrado;
    }
  }
  return BLUEPRINT_PADRAO;
}

function limpar(texto: unknown): string {
  return typeof texto === "string" ? texto.replace(/\s+/g, " ").trim() : "";
}

function limparCorpo(texto: unknown): string {
  return typeof texto === "string" ? texto.trim() : "";
}

/**
 * Arruma o que é só espaço, sem descartar nem inventar item.
 *
 * Diferente de `normalizarProposta`, aqui um item em branco NÃO é removido em
 * silêncio: a tela mostra o que vai ser aplicado, e a action grava exatamente
 * o que a pessoa aprovou. Sumir com uma linha no caminho faria a pessoa aprovar
 * uma lista e receber outra. Quem recusa item incompleto é `validarBlueprint`.
 */
export function normalizarBlueprint(bruta: unknown): BlueprintProposto {
  const objeto: { id?: unknown; respostas?: unknown } =
    bruta && typeof bruta === "object" ? (bruta as { id?: unknown; respostas?: unknown }) : {};
  const lista = Array.isArray(objeto.respostas) ? objeto.respostas : [];
  const respostas: RespostaDoBlueprint[] = lista.map((item) => {
    const registro: { titulo?: unknown; corpo?: unknown; atalho?: unknown } =
      item && typeof item === "object" ? (item as { titulo?: unknown; corpo?: unknown; atalho?: unknown }) : {};
    const atalho = limpar(registro.atalho).replace(/^\//, "");
    return {
      titulo: limpar(registro.titulo),
      corpo: limparCorpo(registro.corpo),
      atalho: atalho || null,
    };
  });
  const id = limpar(objeto.id).slice(0, 60) || "personalizado";
  return { id, respostas };
}

export type ResultadoDoBlueprint =
  | { ok: true; proposta: BlueprintProposto }
  | { ok: false; erros: string[] };

/** Recusa o que o banco recusaria — e diz o motivo em português antes do clique. */
export function validarBlueprint(p: BlueprintProposto): ResultadoDoBlueprint {
  const erros: string[] = [];

  if (p.respostas.length === 0) {
    erros.push("Escolha ao menos uma resposta rápida para aplicar.");
  }
  if (p.respostas.length > MAXIMO_DE_RESPOSTAS) {
    erros.push(`A configuração leva no máximo ${MAXIMO_DE_RESPOSTAS} respostas rápidas.`);
  }

  const titulos = new Set<string>();
  p.respostas.forEach((r, indice) => {
    const n = indice + 1;
    if (!r.titulo) {
      erros.push(`A resposta ${n} precisa de um título.`);
    } else if (r.titulo.length > LIMITE_DO_TITULO) {
      erros.push(`O título da resposta ${n} passa de ${LIMITE_DO_TITULO} caracteres.`);
    } else {
      const chave = chaveDeNome(r.titulo);
      if (titulos.has(chave)) erros.push(`A resposta ${n} repete o título de outra.`);
      titulos.add(chave);
    }

    if (!r.corpo) {
      erros.push(`A resposta ${n} precisa de um texto para enviar.`);
    } else if (r.corpo.length > LIMITE_DO_CORPO) {
      erros.push(`O texto da resposta ${n} passa de ${LIMITE_DO_CORPO} caracteres.`);
    }

    if (r.atalho && r.atalho.length > LIMITE_DO_ATALHO) {
      erros.push(`O atalho da resposta ${n} passa de ${LIMITE_DO_ATALHO} caracteres.`);
    }
  });

  return erros.length === 0 ? { ok: true, proposta: p } : { ok: false, erros };
}

/**
 * A forma que a RPC de importação espera (`fn_importar_blueprint_de_respostas_rapidas`).
 * É o MESMO caminho da rota `POST /api/v1/message-templates/importar` — o
 * blueprint não ganha uma segunda porta de escrita.
 */
export function paraItensDaImportacao(p: BlueprintProposto): {
  titulo: string;
  corpo: string;
  atalho: string | null;
  mostrar_na_barra: boolean;
}[] {
  return p.respostas.map((r) => ({
    titulo: r.titulo,
    corpo: r.corpo,
    atalho: r.atalho,
    mostrar_na_barra: true,
  }));
}
