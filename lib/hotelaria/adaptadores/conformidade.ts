/**
 * O KIT DE CONFORMIDADE: a suíte Vitest que todo adaptador de PMS roda no seu
 * próprio teste. Importado SÓ por `*.test.ts` (importa `vitest`; a cerca está em
 * `universal.test.ts`).
 *
 *   descreverConformidade(meuAdaptador, { ctx, entregasValidas, entregasInvalidas, consulta });
 *
 * Prova: (a) toda saída passa no contrato; (b) a mesma entrega duas vezes dá a
 * mesma saída (é o que deixa a chave da entrega pegar o reenvio do PMS);
 * (c) entrega inválida devolve erro por campo ou `{ ignorar }`, sem lançar, e o
 * motivo não repete valor da entrega; (d) `disponibilidade` devolve ofertas no
 * formato; (e) `sincronizar` termina em até 1000 reservas com o `fetch` do caso.
 */
import { describe, expect, it } from "vitest";

import { reservaCanonicaSchema } from "@/lib/hotelaria/contrato";
import { ADAPTADORES } from "@/lib/hotelaria/adaptadores/index";
import {
  ID_DE_ADAPTADOR,
  MAXIMO_POR_SINCRONIZACAO,
  ofertaDeQuartoSchema,
  type AdaptadorDePms,
  type ConsultaDeDisponibilidade,
  type ContextoDoAdaptador,
  type EntregaRecebida,
  type ResultadoDoRecebimento,
} from "@/lib/hotelaria/adaptadores/porta";

export interface CasosDeConformidade {
  ctx: ContextoDoAdaptador;
  entregasValidas?: EntregaRecebida[];
  entregasInvalidas?: EntregaRecebida[];
  consulta?: ConsultaDeDisponibilidade;
  /** `false` só no teste do próprio kit, com adaptador de mentira fora do registro. */
  registrado?: boolean;
}

/** Valores da entrega que podem identificar alguém (longos o bastante para não serem palavra comum). */
function valoresDaEntrega(valor: unknown, saida: string[] = [], profundidade = 0): string[] {
  if (profundidade > 32) return saida;
  if (typeof valor === "string" && valor.trim().length >= 8) saida.push(valor.trim().toLowerCase());
  else if (typeof valor === "number" && String(valor).length >= 8) saida.push(String(valor));
  else if (Array.isArray(valor)) for (const v of valor) valoresDaEntrega(v, saida, profundidade + 1);
  else if (valor !== null && typeof valor === "object") {
    for (const v of Object.values(valor as Record<string, unknown>)) valoresDaEntrega(v, saida, profundidade + 1);
  }
  return saida;
}

export function descreverConformidade(adaptador: AdaptadorDePms, casos: CasosDeConformidade): void {
  const { ctx } = casos;
  describe(`conformidade: ${adaptador.id}`, () => {
    it("tem id no formato do banco, nome e descrição, e está no registro com esse id", () => {
      expect(adaptador.id).toMatch(ID_DE_ADAPTADOR);
      expect(adaptador.nome.trim()).not.toBe("");
      expect(adaptador.descricao.trim()).not.toBe("");
      if (casos.registrado !== false) expect(ADAPTADORES[adaptador.id]).toBe(adaptador);
    });

    if (adaptador.receber) {
      const receber = adaptador.receber.bind(adaptador);
      const validas = casos.entregasValidas ?? [];
      const invalidas = casos.entregasInvalidas ?? [];

      it("o caso traz ao menos uma entrega válida e uma inválida", () => {
        expect(validas.length).toBeGreaterThan(0);
        expect(invalidas.length).toBeGreaterThan(0);
      });

      it("(a) toda reserva que sai de uma entrega válida passa no contrato", async () => {
        for (const entrega of validas) {
          const r = await receber(ctx, entrega);
          expect(r).toMatchObject({ ok: true });
          if (!("ok" in r) || !r.ok) continue;
          expect(r.reservas.length).toBeGreaterThan(0);
          for (const reserva of r.reservas) expect(reservaCanonicaSchema.safeParse(reserva).success).toBe(true);
        }
      });

      it("(b) a mesma entrega duas vezes dá a mesma saída", async () => {
        for (const entrega of validas) {
          expect(await receber(ctx, structuredClone(entrega))).toEqual(await receber(ctx, structuredClone(entrega)));
        }
      });

      it("(c) entrega inválida devolve erro por campo ou { ignorar }, sem lançar e sem repetir o valor recebido", async () => {
        for (const entrega of invalidas) {
          let r: ResultadoDoRecebimento | undefined;
          await expect((async () => (r = await receber(ctx, entrega)))()).resolves.toBeDefined();
          if (r && "ignorar" in r) {
            expect(typeof r.ignorar).toBe("string");
            continue;
          }
          expect(r).toMatchObject({ ok: false });
          if (!r || !("ok" in r) || r.ok) continue;
          expect(r.erros.length).toBeGreaterThan(0);
          const valores = valoresDaEntrega(entrega.corpo);
          for (const erro of r.erros) {
            expect(erro).toEqual({ indice: expect.any(Number), campo: expect.any(String), motivo: expect.any(String) });
            const motivo = erro.motivo.toLowerCase();
            // O motivo vai para `hotelaria_recebimentos.erro`, que a anonimização não alcança.
            for (const v of valores) expect(motivo.includes(v), `o motivo de ${erro.campo} repete um valor da entrega`).toBe(false);
          }
        }
      });
    }

    if (adaptador.disponibilidade && casos.consulta) {
      const disponibilidade = adaptador.disponibilidade.bind(adaptador);
      const consulta = casos.consulta;
      it("(d) disponibilidade devolve ofertas no formato", async () => {
        const ofertas = await disponibilidade(ctx, consulta);
        expect(Array.isArray(ofertas)).toBe(true);
        for (const oferta of ofertas) expect(ofertaDeQuartoSchema.safeParse(oferta).success).toBe(true);
      });
    }

    if (adaptador.sincronizar) {
      const sincronizar = adaptador.sincronizar.bind(adaptador);
      it(`(e) sincronizar termina em até ${MAXIMO_POR_SINCRONIZACAO} reservas, todas no contrato`, async () => {
        let total = 0;
        for await (const reserva of sincronizar(ctx, new Date(ctx.agora().getTime() - 24 * 60 * 60 * 1000))) {
          total += 1;
          if (total > MAXIMO_POR_SINCRONIZACAO) break;
          expect(reservaCanonicaSchema.safeParse(reserva).success).toBe(true);
        }
        expect(total).toBeLessThanOrEqual(MAXIMO_POR_SINCRONIZACAO);
      });
    }

    if (adaptador.testarConexao) {
      const testarConexao = adaptador.testarConexao.bind(adaptador);
      it("testarConexao responde ok ou motivo, sem lançar", async () => {
        const r = await testarConexao(ctx);
        expect(r.ok === true || (r.ok === false && typeof r.motivo === "string")).toBe(true);
      });
    }
  });
}
