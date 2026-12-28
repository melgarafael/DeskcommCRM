import { z } from "zod";

// Uma parte corresponde a uma revisão nativa inteira. A descrição é uma
// intenção, nunca uma instrução executável ou um comprovante.
const resumo = z
  .string()
  .trim()
  .min(3)
  .max(220)
  .regex(/^[^\r\n]+$/);
// Recibos antigos não têm filtro. Nas partes novas, null indica ausência de
// seleção por etiqueta. A indicação fica no mesmo recibo que a pessoa revisa.
const filtroDaParte = z.strictObject({
  etiqueta: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .regex(/^[^\r\n]+$/),
  dia_do_cadastro: z.iso.date().nullable(),
});
const parte = z.strictObject({
  resultado: resumo,
  filtro: filtroDaParte.nullable().optional(),
  via: z.enum([
    "operacoes_empresa",
    "etiquetas",
    "aplicacao",
    "modelos",
    "ajustes",
    "implantacao",
    "operacao",
    "rotina",
    "catalogo",
    "correcao",
  ]),
});
export const ajusteDeJornada = z.strictObject({ motivo: resumo, requisito: parte });
export type AjusteDeJornada = z.infer<typeof ajusteDeJornada>;
const descricao = z.strictObject({
  objetivo: resumo,
  partes: z.array(parte).min(2).max(6),
});
// A ferramenta nova exige resposta explícita. Só a leitura de recibos aceita a ausência.
export const propostaDeJornada = descricao.extend({
  partes: z
    .array(parte.extend({ filtro: filtroDaParte.nullable() }))
    .min(2)
    .max(6),
});
export const jornadaSchema = descricao
  .extend({
    indice: z.number().int().min(0).max(5),
    anterior: z.uuid().nullable(),
    ajuste: resumo.optional(),
  })
  .refine((j) => j.indice < j.partes.length && (j.indice === 0) === (j.anterior === null));
export type Jornada = z.infer<typeof jornadaSchema>;
export type Via = Jornada["partes"][number]["via"];
export type PropostaDeJornada = z.infer<typeof descricao>;

export function temProxima(j: Jornada | undefined) {
  return !!j && j.indice + 1 < j.partes.length;
}
