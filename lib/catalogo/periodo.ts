/**
 * A LEITURA POR PERÍODO DO CATÁLOGO DATADO — a conta de calendário em código (#5149).
 *
 * Casa de shows, bar com música ao vivo, teatro e restaurante com programação
 * perguntam "o que tem hoje?", "e no fim de semana?", "o que tem esta semana?",
 * "qual a programação do mês?". A conta de qual é a segunda-feira, qual sábado
 * é "esse" e quando termina o mês é exatamente o que o modelo erra (#2889). Ela
 * mora aqui, pura e testável, resolvida no FUSO DA ORGANIZAÇÃO
 * (`organizations.timezone`, a mesma fonte de `lib/agent-engine/agent/fuso-da-org.ts`).
 *
 * ─── O vocabulário é FECHADO, de propósito ──────────────────────────────────
 *
 * `periodo` é obrigatório e só aceita as palavras abaixo. A #2889 mostrou que
 * os modelos preenchem TODO campo opcional: um `dia` opcional chegaria sempre
 * como hoje. Com o período obrigatório, o modelo escolhe uma palavra
 * (`esta_semana`) em vez de fazer conta de calendário.
 *
 * ─── Semirreta [inicio, fim) em instantes absolutos ─────────────────────────
 *
 * Os dois extremos saem em UTC (`Date`) e a janela é SEMIRABERTA: `inicio`
 * inclusive, `fim` exclusivo — a meia-noite seguinte ao último dia civil
 * incluído, no fuso da organização. É a mesma convenção da agenda (#1744),
 * então `inicio_em >= inicio && inicio_em < fim` é a régua de "cai no período".
 * A virada de meia-noite é do fuso da organização, não de UTC: às 23:30 de
 * São Paulo ainda é hoje, embora em UTC já seja o dia seguinte.
 *
 * ─── Segunda a domingo ──────────────────────────────────────────────────────
 *
 * "Esta semana" começa na SEGUNDA e termina no DOMINGO. "Fim de semana" é
 * sábado 00:00 até segunda 00:00: no sábado ou no domingo é o fim de semana
 * corrente; de segunda a sexta é o próximo. `amanha` é o dia civil seguinte ao
 * de hoje no fuso (não um bloco de 24h).
 */

import { diaDaSemanaLocal, partesNoFuso, instanteDe } from "@/lib/agenda/fuso";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

/** O vocabulário fechado de `periodo` — a mesma lista que o schema da tool expõe. */
export const PERIODOS_DO_CATALOGO = [
  "hoje",
  "amanha",
  "fim_de_semana",
  "esta_semana",
  "proxima_semana",
  "este_mes",
  "proximo_mes",
  "proximos",
  "data",
  "intervalo",
] as const;
export type PeriodoDoCatalogo = (typeof PERIODOS_DO_CATALOGO)[number];

export interface EntradaDePeriodo {
  periodo: PeriodoDoCatalogo;
  /** `AAAA-MM-DD` civil no fuso da organização — usado com `periodo: "data"`. */
  dia?: string | null;
  /** `AAAA-MM-DD` civil (inclusive) — usado com `periodo: "intervalo"`. */
  de?: string | null;
  /** `AAAA-MM-DD` civil (inclusive) — usado com `periodo: "intervalo"`. */
  ate?: string | null;
  /** Quantos dias a partir de hoje — usado com `periodo: "proximos"` (1 a 60). */
  dias?: number | null;
}

export interface PeriodoResolvido {
  periodo: PeriodoDoCatalogo;
  /** Instante absoluto do início da janela, inclusive. */
  inicio: Date;
  /** Instante absoluto do fim da janela, exclusivo (meia-noite local do dia seguinte). */
  fim: Date;
  /** Primeiro dia civil incluído, `AAAA-MM-DD` no fuso. */
  inicioCivil: string;
  /** Último dia civil incluído, `AAAA-MM-DD` no fuso. */
  fimCivil: string;
  /** O intervalo em texto curto ("de 24/11 a 30/11"), para o agente repetir ao cliente. */
  rotulo: string;
}

export type MotivoDePeriodoInvalido =
  | "periodo_invalido"
  | "data_invalida"
  | "intervalo_invalido"
  | "dias_invalidos";

export type ResultadoDoPeriodo =
  | ({ ok: true } & PeriodoResolvido)
  | { ok: false; motivo: MotivoDePeriodoInvalido; mensagem: string };

/** Dia do calendário, sem hora e sem fuso — a matéria-prima de toda a conta. */
interface DiaCivil {
  ano: number;
  /** 1-12. */
  mes: number;
  dia: number;
}

const doisDigitos = (n: number): string => String(n).padStart(2, "0");

function diaCivilIso(d: DiaCivil): string {
  return `${d.ano}-${doisDigitos(d.mes)}-${doisDigitos(d.dia)}`;
}

/**
 * Soma dias de CALENDÁRIO. O meio-dia UTC é só âncora aritmética: evita que o
 * horário de verão de um fuso qualquer encurte ou alongue o "dia" somado.
 */
function somarDias(d: DiaCivil, dias: number): DiaCivil {
  const t = new Date(Date.UTC(d.ano, d.mes - 1, d.dia + dias, 12));
  return { ano: t.getUTCFullYear(), mes: t.getUTCMonth() + 1, dia: t.getUTCDate() };
}

/** Domingo = 0, a mesma régua de `diaDaSemanaLocal`. */
function diaDaSemanaCivil(d: DiaCivil): number {
  return new Date(Date.UTC(d.ano, d.mes - 1, d.dia, 12)).getUTCDay();
}

/** Lê `AAAA-MM-DD` e recusa data que não existe no calendário (31/02, mês 13). */
function lerDiaCivil(texto: string | null | undefined): DiaCivil | null {
  const bruto = (texto ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bruto);
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const confere = new Date(Date.UTC(ano, mes - 1, dia, 12));
  if (
    confere.getUTCFullYear() !== ano ||
    confere.getUTCMonth() + 1 !== mes ||
    confere.getUTCDate() !== dia
  ) {
    return null;
  }
  return { ano, mes, dia };
}

function meiaNoite(d: DiaCivil, fuso: string): Date {
  return instanteDe({ ano: d.ano, mes: d.mes, dia: d.dia }, fuso);
}

function rotuloCurto(d: DiaCivil): string {
  return `${doisDigitos(d.dia)}/${doisDigitos(d.mes)}`;
}

function rotuloDaJanela(de: DiaCivil, ate: DiaCivil): string {
  return diaCivilIso(de) === diaCivilIso(ate)
    ? rotuloCurto(de)
    : `de ${rotuloCurto(de)} a ${rotuloCurto(ate)}`;
}

/** O primeiro dia do mês seguinte. */
function mesSeguinte(ano: number, mes: number): DiaCivil {
  const t = new Date(Date.UTC(ano, mes, 1, 12));
  return { ano: t.getUTCFullYear(), mes: t.getUTCMonth() + 1, dia: 1 };
}

/** O último dia do mês (ano, mes). */
function ultimoDiaDoMes(ano: number, mes: number): DiaCivil {
  const t = new Date(Date.UTC(ano, mes, 0, 12));
  return { ano: t.getUTCFullYear(), mes: t.getUTCMonth() + 1, dia: t.getUTCDate() };
}

function invalido(motivo: MotivoDePeriodoInvalido, mensagem: string): ResultadoDoPeriodo {
  return { ok: false, motivo, mensagem };
}

/**
 * Resolve o período pedido em uma janela `[inicio, fim)` de instantes absolutos,
 * no fuso da organização. PURA: o relógio é parâmetro (`agora`), nunca `new
 * Date()` interno, e não toca banco nem rede.
 *
 * Fuso ausente ou inválido degrada para o padrão do produto, como em
 * `fusoUtilizavel` — nunca lança.
 */
export function resolverPeriodoDoCatalogo(
  entrada: EntradaDePeriodo,
  agora: Date,
  fuso: string,
): ResultadoDoPeriodo {
  if (!(PERIODOS_DO_CATALOGO as readonly string[]).includes(entrada.periodo)) {
    return invalido("periodo_invalido", "período desconhecido.");
  }

  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(agora, tz);
  const hoje: DiaCivil = { ano: p.ano, mes: p.mes, dia: p.dia };

  let de: DiaCivil;
  let ate: DiaCivil;

  switch (entrada.periodo) {
    case "hoje":
      de = hoje;
      ate = hoje;
      break;
    case "amanha":
      de = somarDias(hoje, 1);
      ate = de;
      break;
    case "fim_de_semana": {
      const dow = diaDaSemanaCivil(hoje);
      // Sábado ou domingo: o fim de semana corrente (sábado a domingo).
      // Segunda a sexta: o próximo sábado.
      const sabado = dow === 6 ? hoje : dow === 0 ? somarDias(hoje, -1) : somarDias(hoje, 6 - dow);
      de = sabado;
      ate = somarDias(sabado, 1);
      break;
    }
    case "esta_semana":
    case "proxima_semana": {
      // Segunda-feira da semana corrente (domingo = 0 volta 6 dias).
      const segunda = somarDias(hoje, -((diaDaSemanaCivil(hoje) + 6) % 7));
      const inicio = entrada.periodo === "proxima_semana" ? somarDias(segunda, 7) : segunda;
      de = inicio;
      ate = somarDias(inicio, 6);
      break;
    }
    case "este_mes":
      de = { ano: hoje.ano, mes: hoje.mes, dia: 1 };
      ate = ultimoDiaDoMes(hoje.ano, hoje.mes);
      break;
    case "proximo_mes": {
      const primeiro = mesSeguinte(hoje.ano, hoje.mes);
      de = primeiro;
      ate = ultimoDiaDoMes(primeiro.ano, primeiro.mes);
      break;
    }
    case "proximos": {
      const dias = entrada.dias;
      if (dias === null || dias === undefined || !Number.isInteger(dias) || dias < 1 || dias > 60) {
        return invalido("dias_invalidos", "para `proximos`, informe `dias` de 1 a 60.");
      }
      de = hoje;
      ate = somarDias(hoje, dias - 1);
      break;
    }
    case "data": {
      const d = lerDiaCivil(entrada.dia);
      if (!d) return invalido("data_invalida", "informe `dia` como AAAA-MM-DD (data civil válida).");
      de = d;
      ate = d;
      break;
    }
    case "intervalo": {
      const dDe = lerDiaCivil(entrada.de);
      const dAte = lerDiaCivil(entrada.ate);
      if (!dDe || !dAte) {
        return invalido(
          "intervalo_invalido",
          "para `intervalo`, informe `de` e `ate` como AAAA-MM-DD (datas civis válidas).",
        );
      }
      if (diaCivilIso(dDe) > diaCivilIso(dAte)) {
        return invalido("intervalo_invalido", "`de` não pode ser depois de `ate`.");
      }
      de = dDe;
      ate = dAte;
      break;
    }
  }

  const inicio = meiaNoite(de, tz);
  const fim = meiaNoite(somarDias(ate, 1), tz);

  return {
    ok: true,
    periodo: entrada.periodo,
    inicio,
    fim,
    inicioCivil: diaCivilIso(de),
    fimCivil: diaCivilIso(ate),
    rotulo: rotuloDaJanela(de, ate),
  };
}

/**
 * "sáb 29/11, 21h" — a data do item já formatada no fuso da organização, para o
 * agente repetir ao cliente sem converter nada.
 *
 * O nome do dia vem de tabela própria, não de `Intl` com `weekday`: um Node
 * `small-icu` devolveria o nome em inglês sem lançar, e o cliente da casa de
 * shows receberia "sat" na segunda-feira. A hora sai do relógio local
 * (`partesNoFuso`); minuto zero vira "21h", diferente de zero vira "21h30".
 */
const DIAS_ABREVIADOS: Partial<Record<Idioma, readonly string[]>> = {
  "pt-BR": ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"],
  "pt-PT": ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"],
  es: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

export function rotuloDeItemDatado(
  instante: Date,
  fuso: string,
  idioma: Idioma = IDIOMA_PADRAO,
): string {
  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(instante, tz);
  const dow = diaDaSemanaLocal(instante, tz);
  const dias = DIAS_ABREVIADOS[idioma] ?? DIAS_ABREVIADOS[IDIOMA_PADRAO]!;
  const hora = p.minuto === 0 ? `${p.hora}h` : `${p.hora}h${doisDigitos(p.minuto)}`;
  return `${dias[dow] ?? dias[0]} ${doisDigitos(p.dia)}/${doisDigitos(p.mes)}, ${hora}`;
}
