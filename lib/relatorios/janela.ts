/**
 * A JANELA DO RELATÓRIO COMERCIAL — dia civil no fuso da ORGANIZAÇÃO.
 *
 * ─── Por que a janela tem um lugar só ───────────────────────────────────────
 *
 * "Quanto vendemos em setembro" é uma pergunta de CALENDÁRIO, e calendário não
 * existe sem fuso. Em UTC, a venda fechada às 22h do dia 31 de agosto em São
 * Paulo (01h de 1º de setembro em UTC) cairia em setembro; em Tóquio, a mesma
 * venda cairia em agosto. As duas respostas seriam "verdadeiras" e uma delas
 * seria a errada para quem perguntou — por isso o recorte é o fuso da
 * ORGANIZAÇÃO (`organizations.timezone`), nunca o do navegador de quem olha:
 * duas pessoas da mesma empresa têm de ver o mesmo mês.
 *
 * ─── Semiaberta, e por quê ──────────────────────────────────────────────────
 *
 * A janela é `[início do dia 'de', início do dia seguinte a 'ate')`. O `ate` é
 * INCLUSIVO como dia civil (o operador escolhe "até 30/09" e espera ver o dia
 * 30 inteiro) e exclusivo como instante — que é o que impede a venda da
 * meia-noite do dia 1º de outubro de contar em setembro E em outubro.
 *
 * Use the agenda's time conversion so a skipped midnight starts the report at
 * the first local hour of the selected day.
 */
import { instanteDe } from "@/lib/agenda/fuso";
import { fusoValido } from "@/lib/reports/atividades";

/** Fuso de reserva: organização sem `timezone` configurado. */
export const TZ_PADRAO = "UTC";

/**
 * O TETO DE PERÍODO DA TELA DE FATURAMENTO — um valor e uma conta, para as duas
 * rotas que a tela chama com o mesmo `de`/`ate`: `/reports/financeiro` (os
 * números) e `/reports/comercial` (os rankings de negócios ganhos).
 *
 * Enquanto cada rota tinha o seu teto (400 e 366), um período que a tela
 * aceitava fazia os cartões aparecerem e o bloco dos rankings responder erro. O
 * volume dos rankings segue protegido pelo teto de páginas, com `truncado`
 * declarado — não por um teto de dias menor que o da tela.
 */
export const JANELA_MAXIMA_DIAS = 400;

/**
 * O período passa do teto? A régua é a DISTÂNCIA entre os dois dias (`ate - de`),
 * a mesma que `/reports/financeiro` sempre usou: de 01/01 a 05/02 do ano seguinte
 * são 400 e passam; um dia a mais, não. Data impossível dá `NaN`, e `NaN` não
 * passa do teto — recusar formato é trabalho do Zod de cada rota, não daqui.
 */
export function periodoPassaDoTeto(de: string, ate: string): boolean {
  const dias = (Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000;
  return dias > JANELA_MAXIMA_DIAS;
}

/**
 * O fuso pedido serve? Nome torto vai para `Intl` e levanta exceção — a entrada
 * é do banco (ou de uma query string), então a validação é antes do uso.
 */
export function fusoDoRelatorio(tz: string | null | undefined): string {
  const limpo = (tz ?? "").trim();
  return limpo !== "" && fusoValido(limpo) ? limpo : TZ_PADRAO;
}

/** O dia civil seguinte a `YYYY-MM-DD` (aritmética em UTC, sem fuso). */
export function proximoDia(data: string): string {
  const [ano, mes, dia] = data.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, dia + 1)).toISOString().slice(0, 10);
}

/** As partes de parede de um instante no fuso pedido. */
export function partesLocais(
  instante: Date,
  tz: string,
): { ano: number; mes: number; dia: number; hora: number; minuto: number; segundo: number } {
  const formato = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const partes: Record<string, string> = {};
  for (const parte of formato.formatToParts(instante)) partes[parte.type] = parte.value;
  return {
    ano: Number(partes.year),
    mes: Number(partes.month),
    dia: Number(partes.day),
    hora: Number(partes.hour),
    minuto: Number(partes.minute),
    segundo: Number(partes.second),
  };
}

/** O dia civil de um instante, no fuso pedido. */
export function dataNoFuso(instante: Date, tz: string): string {
  const p = partesLocais(instante, tz);
  const dois = (n: number) => String(n).padStart(2, "0");
  return `${p.ano}-${dois(p.mes)}-${dois(p.dia)}`;
}

/** The UTC instant at the start of the local calendar day. */
export function inicioDoDia(data: string, tz: string): Date {
  const [ano, mes, dia] = data.split("-").map(Number) as [number, number, number];
  return instanteDe({ ano, mes, dia }, tz);
}

/**
 * O período pedido, já resolvido em instantes: civil (para a resposta e para a
 * tela) e ISO (para o filtro no banco).
 */
export interface JanelaDoRelatorio {
  /** Primeiro dia civil, inclusivo. */
  de: string;
  /** Último dia civil, INCLUSIVO — o `to` é o começo do dia seguinte. */
  ate: string;
  tz: string;
  /** `[from, to)`: o que vai para `closed_at >= from` e `closed_at < to`. */
  from: string;
  to: string;
}

/** Monta a janela a partir dos dois dias civis e do fuso da organização. */
export function janelaDoRelatorio(de: string, ate: string, tz: string): JanelaDoRelatorio {
  const fuso = fusoDoRelatorio(tz);
  return {
    de,
    ate,
    tz: fuso,
    from: inicioDoDia(de, fuso).toISOString(),
    to: inicioDoDia(proximoDia(ate), fuso).toISOString(),
  };
}

/**
 * O mês civil que contém `instante`, no fuso pedido: o `YYYY-MM-01` da meta e a
 * janela `[from, to)` do mês inteiro. Modo TV e `GET /api/v1/metrics/metas` sem
 * `from` leem daqui, para o mês da meta e o começo da janela serem os mesmos
 * nas duas pontas. Em UTC, das 21h à meia-noite do último dia, São Paulo pedia
 * a meta do mês seguinte.
 */
export function mesNoFuso(instante: Date, tz: string | null | undefined): { periodo: string; from: string; to: string } {
  const fuso = fusoDoRelatorio(tz);
  const mes = dataNoFuso(instante, fuso).slice(0, 7);
  const [ano, numero] = mes.split("-").map(Number) as [number, number];
  const ultimoDia = new Date(Date.UTC(ano, numero, 0)).getUTCDate();
  const janela = janelaDoRelatorio(`${mes}-01`, `${mes}-${String(ultimoDia).padStart(2, "0")}`, fuso);
  return { periodo: `${mes}-01`, from: janela.from, to: janela.to };
}

/**
 * O período PADRÃO do painel: do primeiro dia do mês corrente até hoje, no fuso
 * da organização. É a pergunta que se faz de verdade ("como está o mês"), e o
 * default é declarado na resposta (`padrao: true`) para a tela poder dizer qual
 * período está mostrando.
 */
export function periodoPadrao(agora: Date, tz: string): { de: string; ate: string } {
  const fuso = fusoDoRelatorio(tz);
  const hoje = dataNoFuso(agora, fuso);
  return { de: `${hoje.slice(0, 7)}-01`, ate: hoje };
}
