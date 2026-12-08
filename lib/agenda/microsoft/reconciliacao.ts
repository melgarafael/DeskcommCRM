/**
 * O QUE FAZER com um compromisso e o evento dele no Outlook. Puro.
 *
 * Três lados: o que foi sincronizado por último (base), o CRM agora e o Outlook
 * agora. Se os dois mudaram de formas diferentes, NENHUM é sobrescrito.
 */
export interface Horario {
  inicio: string;
  fim: string;
}

export interface BaseSincronizada extends Horario {
  texto: string;
  convidados: string;
}

export interface LadoDoCrm extends BaseSincronizada {
  situacao: "pending" | "confirmed" | "cancelled" | "completed" | "no_show";
}

/** `null` = o evento não existe mais lá (excluído ou cancelado). */
export type LadoDoOutlook = Horario | null;

export type Decisao =
  | { acao: "nada" }
  | { acao: "criar" }
  | { acao: "atualizar"; mudou: { horario: boolean; texto: boolean; convidados: boolean } }
  | { acao: "remover" }
  /** Os dois já concordam: só falta anotar a base nova. */
  | { acao: "registrar" }
  | { acao: "encerrar" }
  | { acao: "aplicar_remarcacao"; horario: Horario }
  | { acao: "aplicar_cancelamento" }
  | { acao: "conflito"; motivo: "horarios_diferentes" | "excluido_no_outlook" | "cancelado_no_crm" };

const mesmo = (a: Horario, b: Horario) =>
  Date.parse(a.inicio) === Date.parse(b.inicio) && Date.parse(a.fim) === Date.parse(b.fim);

export function decidir(
  base: BaseSincronizada | null,
  crm: LadoDoCrm,
  outlook: LadoDoOutlook,
): Decisao {
  // Realizado ou falta é registro do que passou: o calendário lá fora não muda.
  if (crm.situacao === "completed" || crm.situacao === "no_show") return { acao: "nada" };
  if (!base) return crm.situacao === "cancelled" ? { acao: "nada" } : { acao: "criar" };

  const mudouLa = outlook === null || !mesmo(base, outlook);

  if (crm.situacao === "cancelled") {
    if (outlook === null) return { acao: "encerrar" };
    return mudouLa ? { acao: "conflito", motivo: "cancelado_no_crm" } : { acao: "remover" };
  }

  const mudou = {
    horario: !mesmo(base, crm),
    texto: base.texto !== crm.texto,
    convidados: base.convidados !== crm.convidados,
  };
  const mudouAqui = mudou.horario || mudou.texto || mudou.convidados;

  if (outlook === null)
    return mudouAqui
      ? { acao: "conflito", motivo: "excluido_no_outlook" }
      : { acao: "aplicar_cancelamento" };

  if (!mudouLa) return mudouAqui ? { acao: "atualizar", mudou } : { acao: "nada" };

  // Só o Outlook mexeu no horário. Texto mudado aqui sai na rodada seguinte.
  if (!mudou.horario)
    return {
      acao: "aplicar_remarcacao",
      horario: { inicio: outlook.inicio, fim: outlook.fim },
    };

  if (!mesmo(crm, outlook)) return { acao: "conflito", motivo: "horarios_diferentes" };

  return mudou.texto || mudou.convidados
    ? { acao: "atualizar", mudou: { ...mudou, horario: false } }
    : { acao: "registrar" };
}
