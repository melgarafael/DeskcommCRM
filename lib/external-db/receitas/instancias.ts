/**
 * INSTÂNCIA DE RECEITA: receita escolhida + parâmetros preenchidos na tela,
 * gravada na coluna `receitas` de `external_db_connections` (jsonb).
 *
 * Espelha o padrão de `lib/external-db/fontes.ts` (lerFontesDoBanco): o que
 * vem do banco é validado aqui; bruto inválido → falha fechada, nunca lista
 * parcial. O `fixos` é validado pelo `parametrosFixos` da receita escolhida
 * pela rota de gravação (`validarFixosDaReceita`).
 */
import { z } from "zod";

import { randomId } from "@/lib/random-id";

import { destinoDoInteresseSchema } from "./destino-do-interesse";
import { IDS_DAS_RECEITAS, receitaDe } from "./registro";
import type { InstanciaDeReceita } from "./tipos";
import { RECEITA_WOOCOMMERCE_PRODUTOS } from "./woocommerce";

const MAX_INSTANCIAS = 20;

/**
 * Schema de uma instância de receita. O `fixos` é `unknown` aqui: a validação
 * cruzada `fixos` × `parametrosFixos da receita` é feita pela rota antes de
 * gravar, em `validarFixosDaReceita`.
 */
export const instanciaDeReceitaSchemaItem = z
  .object({
    id: z.string().uuid(),
    receita: z.enum(IDS_DAS_RECEITAS as [string, ...string[]]),
    rotulo: z.string().trim().min(1, "não pode ficar vazio").max(80, "pode ter no máximo 80 caracteres"),
    descricao: z.string().trim().max(300, "pode ter no máximo 300 caracteres"),
    fixos: z.unknown(),
    ativa: z.boolean(),
    /** R5b: onde nasce o negócio quando o cliente se interessa por um item (opcional). */
    destino_do_interesse: destinoDoInteresseSchema.nullable().optional(),
  })
  .strict();

/** A receita que nasce junto com a loja ligada pela chave da API. */
export function receitaDeProdutosDaLoja(): InstanciaDeReceita {
  return {
    id: randomId(),
    receita: RECEITA_WOOCOMMERCE_PRODUTOS.id,
    rotulo: RECEITA_WOOCOMMERCE_PRODUTOS.rotulo,
    descricao: "",
    fixos: {},
    ativa: true,
  };
}

/**
 * Erro de "fixos" inválidos.
 *
 * Carrega os motivos pelo CAMINHO do campo (`fieldErrors`), para a tela mostrar
 * a mensagem do Zod em português — legível por quem opera — em vez de um
 * "Campos inválidos." genérico. A mensagem continua no `message` (com o
 * prefixo `fixos_invalidos:`) para o log e para quem lê o erro cru.
 *
 * O caminho é o INTEIRO ("taxonomias.bairro.taxonomia", "situacao.campo"), não
 * o último pedaço: com o pedaço, "taxonomia" e "campo" viravam o mesmo rótulo
 * na tela, e ninguém sabia o que corrigir.
 */
export class ErroDeFixosInvalidos extends Error {
  /** Os motivos pelo caminho do campo (o mesmo formato que a rota devolve no 422). */
  readonly fieldErrors: Record<string, string[]>;

  constructor(receitaId: string, fieldErrors: Record<string, string[]>) {
    const motivo = Object.entries(fieldErrors)
      .map(([campo, mensagens]) => `${campo}: ${mensagens.join("; ")}`)
      .join("; ");
    super(`fixos_invalidos:${receitaId}: ${motivo}`);
    this.name = "ErroDeFixosInvalidos";
    this.fieldErrors = fieldErrors;
  }
}

/**
 * Valida `fixos` contra o `parametrosFixos` da receita. Lança se não bater.
 * Chamado pela rota de gravação antes de gravar no banco.
 */
export function validarFixosDaReceita(receitaId: string, fixos: unknown): void {
  const receita = receitaDe(receitaId);
  if (!receita) throw new Error(`receita_inexistente:${receitaId}`);
  const parseado = receita.parametrosFixos.safeParse(fixos);
  if (!parseado.success) {
    // Motivo legível (as mensagens do Zod da receita já são em português), não o JSON cru do Zod.
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parseado.error.issues) {
      // O CAMINHO inteiro, com ponto: "categorias.0.taxonomia" diz ONDE
      // falhou; "taxonomia" não diz nada. O ÍNDICE da lista entra também:
      // sem ele, dois campos da mesma lista caíam no mesmo rótulo.
      const chave = issue.path.map((p) => String(p)).join(".");
      (fieldErrors[chave || "fixos"] ??= []).push(issue.message);
    }
    throw new ErroDeFixosInvalidos(receitaId, fieldErrors);
  }
}

const instanciasSchema = z.array(instanciaDeReceitaSchemaItem).max(MAX_INSTANCIAS);

/** Interpreta o que veio do banco. Falha FECHADA: lixo é `{ ok: false }`. */
export function lerReceitasDoBanco(bruto: unknown): { ok: true; instancias: InstanciaDeReceita[] } | { ok: false } {
  const lido = instanciasSchema.safeParse(bruto);
  return lido.success ? { ok: true, instancias: lido.data } : { ok: false };
}

/** Schema do corpo da rota PUT: a lista inteira de instâncias da conexão. */
export const atualizarReceitasSchema = z.object({
  receitas: instanciasSchema,
});
