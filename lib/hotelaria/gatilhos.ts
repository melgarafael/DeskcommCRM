/**
 * Os gatilhos de automação da Hotelaria — a parte que NÃO fala com o banco.
 *
 * Plano: T5 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * ⚠️ Este arquivo não importa NADA em tempo de execução (só tipos). O schema da
 * API (`lib/schemas/webhooks.ts`) e os dois editores de regra (a gaveta e o
 * canvas, que rodam no NAVEGADOR) leem daqui. Um `import` de módulo de servidor
 * levaria cliente de banco e validação de ambiente para o JavaScript da tela —
 * o mesmo cuidado de `lib/automation/gatilho-de-data-do-funil.ts`.
 *
 * ═══ DOIS TIPOS DE GATILHO ═══
 *
 *  - Por STATUS: nascem da ingestão (`lib/hotelaria/ingestao.ts`), quando a
 *    reserva alcança um status (ou muda de datas). A RPC
 *    `fn_hotelaria_gravar_reserva` os grava no `event_log` com a entidade
 *    `contact` e o `reserva_id` da linha.
 *  - Pela DATA DA ESTADIA: não há acontecimento — o dia de "véspera da chegada"
 *    passa em silêncio. Quem percebe é o relógio, na varredura
 *    `app/api/v1/cron/hotelaria-data-da-estadia`, no fuso do HOTEL. O evento é
 *    dirigido a UMA regra (`rule_id` no payload), como o de data do funil.
 *
 * ═══ O SINAL DE `dias` ═══
 *
 * O aviso sai no dia `âncora + dias`: `-1` com âncora na chegada é a VÉSPERA
 * (o "D-1" de quem trabalha em hotel), `+1` com âncora na saída é o dia
 * seguinte ao check-out. É o sinal que se lê no calendário, e o contrário do
 * gatilho de data do funil (lá `dias` conta quanto FALTA) — de propósito: o
 * hoteleiro escreve "D-1", não "faltando 1".
 */
import type { StatusCanonico } from "@/lib/hotelaria/contrato";

/** Os gatilhos que a ingestão emite, um por status alcançado, mais o das datas. */
export const GATILHOS_DE_STATUS = [
  "hotelaria.reserva_confirmada",
  "hotelaria.checkin",
  "hotelaria.checkout",
  "hotelaria.reserva_cancelada",
  "hotelaria.nao_compareceu",
  "hotelaria.datas_alteradas",
] as const;

export type GatilhoDeStatus = (typeof GATILHOS_DE_STATUS)[number];

/** O gatilho do relógio: N dias antes ou depois da chegada ou da saída. */
export const GATILHO_DA_ESTADIA = "hotelaria.data_da_estadia";

/** Os sete — o que some do seletor com a capacidade `hotelaria` desligada. */
export const GATILHOS_DA_HOTELARIA: readonly string[] = [...GATILHOS_DE_STATUS, GATILHO_DA_ESTADIA];

/** Um mês para cada lado. Fora disso não é mais jornada da estadia. */
export const DIAS_DA_ESTADIA_MIN = -30;
export const DIAS_DA_ESTADIA_MAX = 30;

export const ANCORAS_DA_ESTADIA = ["chegada", "saida"] as const;
export type AncoraDaEstadia = (typeof ANCORAS_DA_ESTADIA)[number];

/** O que a regra guarda em `automation_rules.trigger_config`. */
export interface ConfigDaEstadia {
  ancora: AncoraDaEstadia;
  /** O aviso sai em `âncora + dias`. Negativo = antes da data. */
  dias: number;
}

/** A frase da recusa — a mesma na API, na gaveta e no canvas. */
export const MENSAGEM_DA_CONFIG_DA_ESTADIA =
  "Escolha se conta da chegada ou da saída e quantos dias (de -30 a 30).";

/**
 * Lê a configuração do gatilho como veio do banco (jsonb) ou da tela.
 *
 * `null` para o que não é inteiro na faixa ou não tem âncora conhecida: a
 * varredura roda para todas as organizações, e uma regra torta não casa em vez
 * de derrubar as outras. O schema da API usa a MESMA leitura para recusar.
 */
export function configDaEstadia(bruto: unknown): ConfigDaEstadia | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const { ancora, dias } = bruto as Record<string, unknown>;
  if (ancora !== "chegada" && ancora !== "saida") return null;
  if (typeof dias !== "number" || !Number.isInteger(dias)) return null;
  if (dias < DIAS_DA_ESTADIA_MIN || dias > DIAS_DA_ESTADIA_MAX) return null;
  return { ancora, dias };
}

/** O pedaço do `z.RefinementCtx` que a recusa usa — sem importar o Zod. */
interface ContextoDaRecusa {
  addIssue(issue: { code: "custom"; path: Array<string | number>; message: string }): void;
}

/**
 * A recusa do gatilho da estadia sem configuração: regra salva que a varredura
 * não sabe avaliar é a tela dizendo "salvo" e o hóspede sem mensagem.
 *
 * `trigger_event` opcional porque o PATCH parcial pode não trazê-lo — aí não há
 * troca de gatilho e nada a conferir.
 */
export function exigirConfigDaEstadia(
  regra: { trigger_event?: string; trigger_config?: Record<string, unknown> },
  ctx: ContextoDaRecusa,
): void {
  if (regra.trigger_event !== GATILHO_DA_ESTADIA) return;
  if (configDaEstadia(regra.trigger_config)) return;
  ctx.addIssue({ code: "custom", path: ["trigger_config"], message: MENSAGEM_DA_CONFIG_DA_ESTADIA });
}

/**
 * Os status que a varredura considera para uma regra.
 *
 * A jornada fala com quem VEM ou ESTÁ: confirmada e hospedada. A finalizada só
 * entra depois da saída (âncora `saida`, `dias > 0`) — é o "obrigado pela
 * estadia" do dia seguinte. Cancelada, não compareceu e pendente nunca recebem
 * aviso de estadia.
 */
export function statusDaVarredura(config: ConfigDaEstadia): StatusCanonico[] {
  const base: StatusCanonico[] = ["confirmada", "hospedada"];
  return config.ancora === "saida" && config.dias > 0 ? [...base, "finalizada"] : base;
}

/**
 * A data da âncora que a varredura de hoje procura: o aviso sai em
 * `âncora + dias`, então a âncora é `hoje - dias`. Conta em UTC (calendário,
 * sem fuso do servidor no meio). Entrada que não é `YYYY-MM-DD` dá `""`, que
 * não casa com data nenhuma.
 */
export function dataDaAncora(hojeLocal: string, dias: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hojeLocal);
  if (!m || !Number.isInteger(dias)) return "";
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const data = new Date(base - dias * 86_400_000);
  if (Number.isNaN(data.getTime())) return "";
  return data.toISOString().slice(0, 10);
}

/**
 * A trava do "já avisei": regra + reserva + a data da âncora que casou.
 *
 * A data na chave é o REARME: a chegada remarcada é outro episódio, e a véspera
 * nova merece o aviso. A mesma data continua avisando uma vez só.
 */
export function chaveDoAvisoDaEstadia(regraId: string, reservaId: string, dataAlvo: string): string {
  return `${regraId}:${reservaId}:${dataAlvo}`;
}

/**
 * O formulário da estadia nos dois editores (gaveta e canvas). `dias` é TEXTO
 * pelo mesmo motivo dos outros N da tela: o campo vazio não pode virar `0`
 * ("no dia") calado — vira `NaN`, que o schema recusa com a frase certa.
 */
export type EstadiaNaTela = { ancora: AncoraDaEstadia; dias: string };

/** O padrão de regra nova: a véspera da chegada, o aviso mais pedido. */
export const ESTADIA_PADRAO_NA_TELA: EstadiaNaTela = { ancora: "chegada", dias: "-1" };

/** A configuração gravada, pelo MESMO leitor da varredura; torta abre no padrão. */
export function estadiaNaTela(config: unknown): EstadiaNaTela {
  const lida = configDaEstadia(config);
  return lida ? { ancora: lida.ancora, dias: String(lida.dias) } : { ...ESTADIA_PADRAO_NA_TELA };
}

/** O que a tela manda para o `trigger_config`. */
export function estadiaDaTela(tela: EstadiaNaTela): { ancora: AncoraDaEstadia; dias: number } {
  return { ancora: tela.ancora, dias: tela.dias.trim() === "" ? Number.NaN : Number(tela.dias) };
}
