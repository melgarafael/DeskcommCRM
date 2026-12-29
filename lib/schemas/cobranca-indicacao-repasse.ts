import { z } from "zod";

import { COMPETENCIA_REGEX } from "@/lib/cobranca/indicacao";
import { diaDoPagamento } from "@/lib/cobranca/pagamento-manual";
import { MOEDAS } from "@/lib/cobranca/vocabulario";

/**
 * O corpo de `POST /api/v1/admin/cobranca/indicacoes/repasses` (#6464, saída
 * 2): a indicadora, a competência (`YYYY-MM`), o valor pago em centavos, a
 * moeda e o dia do pagamento. A chave única parcial do banco
 * `(organization_id, competencia, moeda) where estornado_em is null` —
 * `organization_id` é a indicadora — é quem decide a idempotência; aqui só se
 * recusa o que já não passaria no CHECK.
 */
export const repasseDaIndicacaoSchema = z.strictObject({
  indicador_organization_id: z.string().uuid(),
  competencia: z.string().regex(COMPETENCIA_REGEX, "Competência deve estar no formato AAAA-MM."),
  valor_cents: z.number().int().positive("O valor do repasse deve ser maior que zero."),
  moeda: z.enum(MOEDAS).default("BRL"),
  pago_em: z
    .string()
    .refine((valor) => diaDoPagamento(valor) !== null, "Data do pagamento inválida."),
});

export type RepasseDaIndicacaoPedido = z.infer<typeof repasseDaIndicacaoSchema>;

/**
 * O corpo de `PATCH /api/v1/admin/cobranca/indicacoes/repasses`: o id do
 * lançamento errado que recebe estorno. O estorno não apaga a linha — grava
 * `estornado_em`/`estornado_por` e libera o mês e a moeda para um novo
 * lançamento.
 */
export const estornoDaIndicacaoSchema = z.strictObject({
  id: z.string().uuid(),
});

export type EstornoDaIndicacaoPedido = z.infer<typeof estornoDaIndicacaoSchema>;
