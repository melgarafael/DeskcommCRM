/**
 * A TABELA DE DESFECHOS (desenho §8.3): o que a leitura do gateway muda na
 * cobrança. Pura. Quem escreve é `conferir.ts`, por compare-and-set.
 *
 * O valor comparado é o REGISTRADO aqui (`valor_cents`), não o que o gateway diz
 * ter cobrado: se alguém editou a cobrança no painel dele, a diferença aparece.
 */
import type { CobrancaLida } from "./adaptadores/porta";
import type { MotivoDeConferencia, SituacaoDoRecebimento } from "./vocabulario";

export type AvisoSemMudanca = "devolvido" | "contestada" | "situacao_desconhecida";

export type Desfecho =
  | { tipo: "nada" }
  /** O que esta entrega lê e ainda não trata: a equipe fica sabendo, a linha não muda. */
  | { tipo: "avisa"; aviso: AvisoSemMudanca }
  | {
      tipo: "muda";
      status: Extract<SituacaoDoRecebimento, "paga" | "a_conferir" | "cancelada">;
      motivo: MotivoDeConferencia | null;
      /** Fechar o negócio e o que mais seguir de um pagamento limpo. */
      efeitos: boolean;
    };

export function decidirDesfecho(
  antes: { status: SituacaoDoRecebimento; valor_cents: number; valor_pago_cents: number | null },
  lida: Pick<CobrancaLida, "situacao" | "pagoCents" | "estornadoCents">,
): Desfecho {
  switch (lida.situacao) {
    case "desconhecida":
      return { tipo: "avisa", aviso: "situacao_desconhecida" };
    case "contestada":
      return { tipo: "avisa", aviso: "contestada" };
    case "em_estorno":
    case "estornada":
      return { tipo: "avisa", aviso: "devolvido" };
    case "cancelada":
      // Apagada no painel do gateway: ninguém mais consegue pagar por ela.
      return antes.status === "pendente" ? { tipo: "muda", status: "cancelada", motivo: null, efeitos: false } : { tipo: "nada" };
    case "pendente":
    case "atrasada":
      return { tipo: "nada" };
    case "paga":
      break;
  }

  const pago = lida.pagoCents;
  const jaLido = antes.valor_pago_cents ?? 0;
  if (pago > jaLido) {
    if (antes.status === "cancelada" || antes.status === "expirada") {
      return { tipo: "muda", status: "a_conferir", motivo: "fora_do_prazo", efeitos: false };
    }
    if (antes.status === "paga") return { tipo: "muda", status: "paga", motivo: "em_dobro", efeitos: false };
    if (antes.status === "pendente" || antes.status === "a_conferir") {
      if (pago < antes.valor_cents) return { tipo: "muda", status: "a_conferir", motivo: "a_menor", efeitos: false };
      return { tipo: "muda", status: "paga", motivo: pago > antes.valor_cents ? "a_maior" : null, efeitos: true };
    }
  }
  return lida.estornadoCents > 0 ? { tipo: "avisa", aviso: "devolvido" } : { tipo: "nada" };
}
