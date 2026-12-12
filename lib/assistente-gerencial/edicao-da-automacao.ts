import { textoDoAssistente } from "./textos";
import { z } from "zod";
import { actionSchema, TRIGGER_EVENTS } from "@/lib/schemas/webhooks";
import { acaoEhEditavel } from "@/lib/automation/acoes-editaveis";
import {
  excluirCaixa,
  inserirDepois,
  organizar,
  percorrer,
  proximoId,
  validarDesenho,
  MAXIMO_DE_ACOES,
  LARGURA_DA_CAIXA,
  type AcaoDaRegra,
  type CaixaDoDesenho,
  type Desenho,
  type RegraGravada,
} from "@/lib/automation/desenho-da-regra";

/** A IA só propõe operações que o editor em fila já executa. Nunca salva ou ativa. */
export const edicaoDaAutomacaoSchema = z.strictObject({
  operacoes: z
    .array(
      z.discriminatedUnion("tipo", [
        z.strictObject({ tipo: z.literal("renomear"), nome: z.string().trim().min(1).max(120) }),
        z.strictObject({ tipo: z.literal("definir_gatilho"), evento: z.enum(TRIGGER_EVENTS) }),
        z.strictObject({
          tipo: z.literal("exigir_tag"),
          campo: z.enum(["contact.tags", "lead.tags"]),
          tag: z.string().trim().min(1).max(100),
        }),
        z.strictObject({
          tipo: z.literal("adicionar_acao"),
          acao: actionSchema,
          depois_de: z.string().max(80).optional(),
        }),
        z.strictObject({
          tipo: z.literal("adicionar_mensagem_no_canal_unico"),
          template: z.string().trim().min(1).max(2000),
          depois_de: z.string().max(80).optional(),
        }),
        z.strictObject({
          tipo: z.literal("editar_acao"),
          id: z.string().max(80),
          acao: actionSchema,
        }),
        z.strictObject({ tipo: z.literal("remover_acao"), id: z.string().max(80) }),
      ]),
    )
    .min(1)
    .max(10),
});

/** O modelo precisa saber onde existe um webhook, mas a URL, cabeçalhos e o segredo ficam com o editor. */
export function desenhoParaModelo(desenho: Desenho) {
  return {
    ...desenho,
    caixas: desenho.caixas.map((caixa) => {
      if (caixa.data.kind !== "acao") return caixa;
      const tipo = caixa.data.acao?.type;
      // As opções de ai_decide também podem conter webhooks.
      if (tipo !== "call_webhook" && tipo !== "ai_decide") return caixa;
      return { ...caixa, data: { kind: "acao", acao: { type: tipo } } };
    }),
  };
}

/** Confere o caso explícito de elegibilidade antes de oferecer uma ação no desenho.
 * Restrições abertas continuam sujeitas à revisão do operador. */
export function conferirEtiquetaPedida(pedido: string, desenho: Desenho) {
  const filtro = percorrer(desenho).condicoes?.data;
  const linhas = filtro?.kind === "condicoes" && !filtro.grupoPreservado ? filtro.linhas : [];
  const etiquetas = pedido.matchAll(
    /(?:somente|apenas|só)\s+(?:para\s+|a\s+)?(?:os\s+)?(contatos?|leads?|negócios?)\s+com\s+(?:a\s+)?(?:etiqueta|tag)\s+(?:["“]([^"”]+)["”]|([\p{L}\d_-]+)(?=\s*(?:[.,;!?]|$|\be\b)))/giu,
  );
  for (const [, alvo, citada, simples] of etiquetas) {
    const campo = alvo?.toLowerCase().startsWith("contato") ? "contact.tags" : "lead.tags";
    if (
      !linhas.some(
        (linha) =>
          linha.field === campo && linha.op === "contains" && linha.value === (citada ?? simples),
      )
    ) {
      throw new Error(
        "A proposta não confirmou o filtro de etiqueta solicitado. Revise o pedido e tente novamente.",
      );
    }
  }
}

export function aplicarEdicaoDaAutomacao(
  nomeInicial: string,
  desenhoInicial: Desenho,
  edicao: z.infer<typeof edicaoDaAutomacaoSchema>,
  regraGravada: RegraGravada | null,
  idioma = "pt-BR",
  recursos: { canalUnicoId?: string } = {},
) {
  let nome = nomeInicial;
  let desenho = structuredClone(desenhoInicial);
  let mudouFila = false;
  const acaoValida = (valor: unknown): AcaoDaRegra => {
    const parsed = actionSchema.safeParse(valor);
    if (!parsed.success || parsed.data.type === "ai_decide" || !acaoEhEditavel(parsed.data.type)) {
      throw new Error(
        "A ação proposta não é configurável neste editor. Complete os campos pelo painel ou peça outra ação.",
      );
    }
    return parsed.data as AcaoDaRegra;
  };
  for (const op of edicao.operacoes) {
    if (op.tipo === "renomear") {
      nome = op.nome;
      continue;
    }
    if (op.tipo === "definir_gatilho") {
      desenho = {
        ...desenho,
        caixas: desenho.caixas.map((c) =>
          c.data.kind === "gatilho" ? { ...c, data: { ...c.data, evento: op.evento } } : c,
        ),
      };
      continue;
    }
    if (op.tipo === "exigir_tag") {
      const filtro = percorrer(desenho).condicoes;
      const linha = { field: op.campo, op: "contains" as const, value: op.tag };
      if (filtro?.data.kind === "condicoes") {
        if (filtro.data.grupoPreservado)
          throw new Error("Revise o grupo de condições existente no editor.");
        if (
          filtro.data.linhas.some(
            (c) => c.field === linha.field && c.op === linha.op && c.value === linha.value,
          )
        )
          continue;
        filtro.data.linhas = [...filtro.data.linhas, linha];
      } else {
        desenho = inserirDepois(desenho, null, {
          id: proximoId(
            desenho.caixas.map((c) => c.id),
            "condicoes",
          ),
          type: "condicoes",
          position: { x: 0, y: 0 },
          data: { kind: "condicoes", linhas: [linha] },
        });
        mudouFila = true;
      }
      continue;
    }
    if (op.tipo === "adicionar_mensagem_no_canal_unico") {
      if (!recursos.canalUnicoId) {
        throw new Error(
          "Escolha o número conectado no editor antes de pedir uma mensagem automática.",
        );
      }
      if (percorrer(desenho).acoes.length >= MAXIMO_DE_ACOES)
        throw new Error("A automação já tem o máximo de ações.");
      if (op.depois_de && !desenho.caixas.some((c) => c.id === op.depois_de))
        throw new Error("A caixa indicada não existe mais.");
      const nova: CaixaDoDesenho = {
        id: proximoId(
          desenho.caixas.map((c) => c.id),
          "acao",
        ),
        type: "acao",
        position: { x: 0, y: 0 },
        data: {
          kind: "acao",
          acao: {
            type: "send_whatsapp_message",
            config: { channel_session_id: recursos.canalUnicoId, template: op.template },
          },
        },
      };
      desenho = inserirDepois(desenho, op.depois_de ?? null, nova);
      mudouFila = true;
      continue;
    }
    if (op.tipo === "adicionar_acao") {
      if (percorrer(desenho).acoes.length >= MAXIMO_DE_ACOES)
        throw new Error("A automação já tem o máximo de ações.");
      if (op.depois_de && !desenho.caixas.some((c) => c.id === op.depois_de))
        throw new Error("A caixa indicada não existe mais.");
      const nova: CaixaDoDesenho = {
        id: proximoId(
          desenho.caixas.map((c) => c.id),
          "acao",
        ),
        type: "acao",
        position: { x: 0, y: 0 },
        data: { kind: "acao", acao: acaoValida(op.acao) },
      };
      desenho = inserirDepois(desenho, op.depois_de ?? null, nova);
      mudouFila = true;
      continue;
    }
    const existente = desenho.caixas.find((c) => c.id === op.id);
    if (!existente || existente.data.kind !== "acao" || existente.data.acao.type === "ai_decide") {
      throw new Error("A ação indicada não pode ser editada por este assistente.");
    }
    if (op.tipo === "remover_acao") {
      desenho = excluirCaixa(desenho, op.id);
      mudouFila = true;
    } else
      desenho = {
        ...desenho,
        caixas: desenho.caixas.map((c) =>
          c.id === op.id ? { ...c, data: { kind: "acao" as const, acao: acaoValida(op.acao) } } : c,
        ),
      };
  }
  if (mudouFila) {
    const posicoes = new Map(desenhoInicial.caixas.map((caixa) => [caixa.id, caixa.position]));
    desenho = organizar(desenho);
    const ocupadas = desenho.caixas.flatMap((caixa) => posicoes.get(caixa.id) ?? []);
    desenho.caixas = desenho.caixas.map((caixa) => {
      const anterior = posicoes.get(caixa.id);
      if (anterior) return { ...caixa, position: anterior };
      const position = { ...caixa.position };
      while (
        ocupadas.some(
          (p) => Math.abs(p.x - position.x) < LARGURA_DA_CAIXA && Math.abs(p.y - position.y) < 100,
        )
      ) {
        position.x += LARGURA_DA_CAIXA + 32;
      }
      ocupadas.push(position);
      return { ...caixa, position };
    });
  }
  const validacao = validarDesenho({ nome, desenho, regraGravada });
  if (!validacao.ok) {
    const primeiro = validacao.problemas[0]?.mensagem;
    throw new Error(
      primeiro ??
        "A proposta deixou campos obrigatórios incompletos. Complete-os no editor e tente novamente.",
    );
  }
  return {
    nome,
    desenho,
    descricao: edicao.operacoes
      .map((op) => {
        switch (op.tipo) {
          case "renomear":
            return textoDoAssistente("usar o nome “{nome}”", idioma, { nome: op.nome });
          case "exigir_tag":
            return textoDoAssistente(
              op.campo === "contact.tags"
                ? "exigir a etiqueta “{tag}” no contato"
                : "exigir a etiqueta “{tag}” no negócio",
              idioma,
              { tag: op.tag },
            );
          case "definir_gatilho":
            return textoDoAssistente("usar o gatilho {evento}", idioma, { evento: op.evento });
          case "adicionar_acao":
            if (op.acao.type === "add_tag")
              return textoDoAssistente("adicionar as etiquetas {tags}", idioma, {
                tags: op.acao.config.tags.join(", "),
              });
            return textoDoAssistente("adicionar a ação {tipo}", idioma, { tipo: op.acao.type });
          case "editar_acao":
            return textoDoAssistente("editar a ação {id}", idioma, { id: op.id });
          case "remover_acao":
            return textoDoAssistente("remover a ação {id}", idioma, { id: op.id });
          case "adicionar_mensagem_no_canal_unico":
            return textoDoAssistente("adicionar uma mensagem ao canal conectado", idioma);
        }
      })
      .join(", "),
  };
}
