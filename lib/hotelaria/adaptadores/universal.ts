/**
 * O ADAPTADOR UNIVERSAL: qualquer PMS que saiba mandar um webhook (ou que
 * passe por um Zapier/Make no meio). Não conhece PMS nenhum — o tradutor que a
 * agência monta na tela (`ctx.mapeamento`) diz onde está cada campo.
 */
import { traduzir } from "@/lib/hotelaria/mapeamento";
import type { AdaptadorDePms } from "@/lib/hotelaria/adaptadores/porta";

export const adaptadorUniversal: AdaptadorDePms = {
  id: "universal",
  nome: "Conexão universal (webhook)",
  descricao:
    "Para qualquer sistema de reservas que envie um webhook. Você indica na tela onde está cada informação da reserva.",
  async receber(ctx, entrega) {
    try {
      return traduzir(entrega.corpo, ctx.mapeamento);
    } catch {
      // `traduzir` não lança; isto é só a promessa da porta escrita no código.
      return { ok: false, erros: [{ indice: 0, campo: "entrega", motivo: "entrega ilegível" }] };
    }
  },
};
