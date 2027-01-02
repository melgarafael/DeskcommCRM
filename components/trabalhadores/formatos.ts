import { instanteDaParede } from "@/lib/agenda/google/tempo";
import { comOSistema, esperaVoce, type AcaoDaTarefa, type EventoDaTarefa, type PendenciasDaTarefa, type TarefaResumo } from "@/lib/trabalhadores/respostas";
import { TAREFA_ENCERRADA, type RetratoDeMetrica, type SituacaoDaTarefa } from "@/lib/trabalhadores/contratos";

import { COM_TOTAL, FALTA_PARA_COMECAR, oQueFazer } from "./rotulos";

type T = (texto: string) => string;

/** Número ausente é "não medido". Zero só aparece quando alguém mediu zero. */
export function numero(v: number | null | undefined, t: T, tag: string): string {
  return v === null || v === undefined ? t("não medido") : v.toLocaleString(tag);
}

export function custo(microdolares: number | null | undefined, t: T, tag: string): string {
  if (microdolares === null || microdolares === undefined) return t("não medido");
  const dolares = microdolares / 1_000_000;
  // Um gasto menor que um centavo não pode aparecer como zero.
  const casas = dolares > 0 && dolares < 0.01 ? 4 : 2;
  return dolares.toLocaleString(tag, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: casas,
    maximumFractionDigits: casas,
  });
}

export function duracao(segundos: number | null | undefined, t: T): string {
  if (segundos === null || segundos === undefined) return t("não medido");
  if (segundos < 60) return t("{n} s").replace("{n}", String(Math.round(segundos)));
  const minutos = Math.round(segundos / 60);
  if (minutos < 60) return t("{n} min").replace("{n}", String(minutos));
  const horas = Math.floor(minutos / 60);
  return t("{h} h {m} min").replace("{h}", String(horas)).replace("{m}", String(minutos % 60));
}

export function valorDaMetrica(
  m: Pick<RetratoDeMetrica, "metrica" | "valor" | "numerador" | "denominador" | "unidade">, t: T, tag: string,
): string {
  const valor = soOValor(m, t, tag);
  if (m.valor === null || !m.denominador) return valor;
  return t(COM_TOTAL[m.metrica])
    .replace("{valor}", valor).replace("{n}", numero(m.numerador, t, tag)).replace("{total}", numero(m.denominador, t, tag));
}

function soOValor(m: Pick<RetratoDeMetrica, "valor" | "unidade">, t: T, tag: string): string {
  if (m.valor === null) return t("não medido");
  if (m.unidade === "segundos") return duracao(m.valor, t);
  if (m.unidade === "proporcao") {
    return m.valor.toLocaleString(tag, { style: "percent", maximumFractionDigits: 1 });
  }
  return m.valor.toLocaleString(tag);
}

export function dataHora(iso: string, tag: string, fuso?: string): string {
  return new Date(iso).toLocaleString(tag, { dateStyle: "short", timeStyle: "short", timeZone: fuso });
}

/** Com o dia da semana: é ele que explica a mensagem que esperou o fim de semana. */
export const diaEHora = (iso: string, tag: string, fuso: string): string =>
  new Date(iso).toLocaleString(tag, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: fuso });

/**
 * Um período do servidor. Tarefa guarda dias civis, os dois inclusivos; análise e número guardam
 * instantes, com o fim fora do período: meia-noite do dia 28 quer dizer "até o dia 27".
 */
export function periodo(de: string, ate: string, tag: string, fuso: string): string {
  if (!de.includes("T")) return `${dia(de, tag)} – ${dia(ate, tag)}`;
  const mostrar = (ms: number) => new Date(ms).toLocaleDateString(tag, { dateStyle: "short", timeZone: fuso });
  return `${mostrar(Date.parse(de))} – ${mostrar(Math.max(Date.parse(de), Date.parse(ate) - 1))}`;
}

/** Dia civil (`2026-12-21`) sem passar por fuso: meia-noite UTC viraria o dia anterior no Brasil. */
export function dia(civil: string, tag: string): string {
  return new Date(`${civil}T12:00:00Z`).toLocaleDateString(tag, { dateStyle: "short", timeZone: "UTC" });
}

/** O dia civil de `n` dias atrás no fuso da empresa. */
export function diaCivil(fuso: string, diasAtras = 0, agora = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: fuso, dateStyle: "short" }).format(agora);
  const d = new Date(`${partes}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - diasAtras);
  return d.toISOString().slice(0, 10);
}

/** Dia e hora escolhidos num campo (`2026-12-21T18:00`), lidos no fuso da empresa: o mesmo em que a tela mostra. Vazio = não é data. */
export function instanteNoFuso(escolhido: string, fuso: string): string {
  const [ano = NaN, mes = NaN, dia = NaN, hora, minuto, segundo] = escolhido.split(/\D/).map(Number);
  return instanteDaParede({ ano, mes, dia, hora, minuto, segundo }, fuso)?.toISOString() ?? "";
}

export function baixarArquivo(nome: string, conteudo: string, tipo: string): void {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Decisão pendente ou mudança sem confirmação põe a tarefa aberta com a pessoa, seja qual for a situação. Melhorar o
 * sistema também é trabalho dela: na fila, quem falta agir é ela. O filtro da lista segue a mesma regra (`CONDICAO`,
 * no servidor): o que ele mostra cai na coluna de mesmo nome.
 */
export const colunaDe = (x: Pick<TarefaResumo, "situacao" | "tipo" | keyof PendenciasDaTarefa>): SituacaoDaTarefa => {
  if (TAREFA_ENCERRADA.includes(x.situacao)) return x.situacao;
  if (comOSistema(x)) return "em_execucao";
  return esperaVoce(x) || (x.tipo === "contribuir" && x.situacao === "na_fila") ? "aguardando_resposta" : x.situacao;
};

/** O que falta para a tarefa andar, e de quem depende. O que espera a pessoa vem primeiro. Encerrada não tem próximo passo. */
export function proximoPasso(x: Pick<TarefaResumo, "situacao" | "tipo" | "motivo" | "falta" | keyof PendenciasDaTarefa>, t: T): string | null {
  const encerrada = ["concluida", "falhou", "cancelada"].includes(x.situacao);
  if (x.decisoes_pendentes > 0 && !encerrada && x.situacao !== "aguardando_resposta" && x.situacao !== "em_revisao") {
    return t("Abrir a tarefa: há uma decisão pendente");
  }
  if (x.decisoes_pendentes === 0 && esperaVoce(x)) return t("Abrir a tarefa e conferir a mudança sem confirmação");
  switch (x.situacao) {
    case "aguardando_resposta":
      return t("Responder à pergunta do trabalhador");
    case "em_revisao":
      if (!comOSistema(x)) return t("Decidir a proposta");
      return x.aplicando
        ? t("O sistema está aplicando o que foi aprovado, nada depende de você agora")
        : t("O sistema está terminando esta etapa, nada depende de você agora");
    case "na_fila":
      if (x.tipo === "contribuir") return t("Abrir a tarefa e preparar a contribuição");
      if (x.falta) return t(FALTA_PARA_COMECAR[x.falta]);
      return x.motivo ? null : t("Começa sozinha quando chegar a vez");
    case "em_execucao":
      return t("O trabalhador está fazendo, nada depende de você agora");
    case "bloqueada":
      return x.motivo ? t(oQueFazer(x.motivo)) : t("Começa quando a outra tarefa terminar");
    case "pausada":
      return t("Retomar quando quiser continuar");
    case "falhou":
      return t(oQueFazer(x.motivo));
    case "acompanhando":
      return t("Nada a fazer: a tarefa segue sozinha quando o resultado sair");
    default:
      return null;
  }
}

const HORA_MS = 3_600_000;
/** Há quanto tempo nada acontece na tarefa. Menos de uma hora, ou encerrada: não há o que avisar. */
export function semNovidade(x: Pick<TarefaResumo, "situacao" | "atualizada_em">, t: T, tag: string, agora = Date.now()): string | null {
  if (["concluida", "falhou", "cancelada"].includes(x.situacao)) return null;
  const horas = Math.floor((agora - Date.parse(x.atualizada_em)) / HORA_MS);
  if (!(horas >= 1)) return null;
  const dias = Math.floor(horas / 24);
  if (dias >= 1) return dias === 1 ? t("Sem novidade há 1 dia") : t("Sem novidade há {n} dias").replace("{n}", dias.toLocaleString(tag));
  return horas === 1 ? t("Sem novidade há 1 hora") : t("Sem novidade há {n} horas").replace("{n}", horas.toLocaleString(tag));
}

/** Os números que o próprio acontecimento traz. Campo que falta, ou que não é número, não vira zero. */
export function contagemDoEvento({ tipo, dados }: Pick<EventoDaTarefa, "tipo" | "dados">, t: T, tag: string): string | null {
  const contar = (campo: string, uma: string, varias: string) => {
    const n = dados[campo];
    return typeof n !== "number" ? null : n === 1 ? uma : varias.replace("{n}", n.toLocaleString(tag));
  };
  switch (tipo) {
    case "lote_entregue":
      return contar("conversas", t("1 conversa"), t("{n} conversas"));
    case "lote_lido":
      return contar("lidas", t("1 conversa lida inteira até aqui"), t("{n} conversas lidas inteiras até aqui"));
    case "entrega_criada":
      return contar("achados", t("1 achado"), t("{n} achados"));
    case "proposta_criada":
      return contar("itens", t("1 item"), t("{n} itens"));
    case "proposta_decidida":
      return dados.excluidos === 0 ? null : contar("excluidos", t("1 item ficou de fora"), t("{n} itens ficaram de fora"));
    case "ensaio_iniciado":
      return contar("casos", t("1 comparação"), t("{n} comparações"));
    case "ensaio_concluido": {
      const partes = [
        contar("melhor", t("1 melhor"), t("{n} melhores")),
        contar("igual", t("1 igual"), t("{n} iguais")),
        contar("pior", t("1 pior"), t("{n} piores")),
        dados.sem_veredito === 0 ? null : contar("sem_veredito", t("1 ficou sem comparação"), t("{n} ficaram sem comparação")),
      ].filter(Boolean);
      return partes.length > 0 ? partes.join(" · ") : null;
    }
    default:
      return null;
  }
}

/** O que a lista oferece por situação. No detalhe vale `acoes_permitidas`, que vem do servidor. */
export function acoesDaSituacao(s: SituacaoDaTarefa): AcaoDaTarefa[] {
  if (s === "concluida" || s === "cancelada") return [];
  if (s === "falhou") return ["retomar"];
  if (s === "pausada") return ["retomar", "cancelar"];
  if (s === "acompanhando") return ["cancelar"];
  return ["pausar", "cancelar"];
}
