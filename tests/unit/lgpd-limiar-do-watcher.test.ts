// @vitest-environment node
/**
 * O WATCHER DE SLA CONTA O MESMO TIPO DE DIA QUE O `due_at` (#2346).
 *
 * ═══ O DEFEITO, MEDIDO ANTES DO CONSERTO ═══
 *
 * O cron `app/api/v1/cron/lgpd-sla-watcher` selecionava por
 * `received_at <= agora − 5 dias` (data_request) e `− 10 dias` (redact): DIAS
 * CORRIDOS. O prazo que ele antecipa (`due_at`) é contado em DIAS ÚTEIS
 * (`computeDueAt`). Os dois limiares tinham o mesmo nome — D+5, D+10 — e réguas
 * diferentes, então o alarme chegava SEMPRE antes do marco, e a distância não é
 * um arredondamento: com o calendário brasileiro, um data_request recebido em
 * 2026-11-10 disparava em 2026-11-15, dois dias antes do D+5 útil (2026-11-17);
 * um redact recebido em 2026-09-14 disparava em 2026-09-24, quatro dias antes
 * (2026-09-28).
 *
 * O conserto não muda o NÚMERO do limiar (5 e 10 continuam 5 e 10): muda a
 * UNIDADE, e a régua passa a ser a mesma função que ESCREVE `due_at`. Um prazo
 * legal não pode ser encurtado por uma conta de alarme.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { HOLIDAYS_BR_ISO } from "@/lib/lgpd/holidays-br";
import { HOLIDAYS_PT_ISO } from "@/lib/lgpd/holidays-pt";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { computeDueAt, limiarDeDiasUteisAtingido } from "@/lib/lgpd/sla";
import { pascoaDoAno } from "@/lib/lgpd/pascoa";

const DIA_MS = 86_400_000;
const RAIZ = process.cwd();
const ROTA = "app/api/v1/cron/lgpd-sla-watcher/route.ts";

const FERIADOS_BR = new Set(HOLIDAYS_BR_ISO);
const FERIADOS_PT = new Set(HOLIDAYS_PT_ISO);

/** O dia civil do instante, no eixo em que `computeDueAt` conta. */
const civil = (instante: Date): string => instante.toISOString().slice(0, 10);

/** `YYYY-MM-DD` → meia-noite UTC daquele dia. */
const dia = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

/**
 * A CONTA ANTIGA, transcrita: limiar em DIAS CORRIDOS desde o recebimento.
 * Ela mora no teste de propósito — é a versão que precisa reprovar.
 */
const limiarEmDiasCorridos = (recebido: string, dias: number): string =>
  civil(new Date(dia(recebido).getTime() + dias * DIA_MS));

/** O dia do limiar em DIAS ÚTEIS, pelo caminho do produto. */
const limiarEmDiasUteis = (recebido: string, dias: number, feriados: Set<string>): string =>
  civil(computeDueAt(dia(recebido), dias, feriados));

/** Dispara naquele dia? A pergunta que o cron faz, com o `agora` do dia. */
const disparaEm = (
  recebido: string,
  dias: number,
  feriados: Set<string>,
  quando: string,
  hora = 12,
): boolean =>
  limiarDeDiasUteisAtingido(
    recebido,
    dias,
    new Date(`${quando}T${String(hora).padStart(2, "0")}:00:00.000Z`),
    feriados,
  );

/** O arquivo SEM comentários — o gate mede código, não a prosa sobre o código. */
function codigoSemComentario(arquivo: string): string {
  return readFileSync(join(RAIZ, arquivo), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

/** Os números de um mapa `const NOME ... = { chave: N, ... }` do fonte. */
function numerosDoMapa(fonte: string, nome: string): Record<string, number> {
  const bloco = new RegExp(`${nome}[^=]*=\\s*\\{([\\s\\S]*?)\\}`).exec(fonte)?.[1] ?? "";
  const mapa: Record<string, number> = {};
  for (const m of bloco.matchAll(/(\w+)\s*:\s*(\d+)/g)) {
    if (m[1] && m[2]) mapa[m[1]] = Number(m[2]);
  }
  return mapa;
}

describe("o limiar do watcher conta DIAS ÚTEIS, como o due_at (#2346)", () => {
  // ─────────────────────────────────────────────────────────────────────────
  // REPRODUÇÃO — o defeito, com os dois números lado a lado
  // ─────────────────────────────────────────────────────────────────────────
  it("o alarme de D+5 chegava 2 dias cedo: 15/11 corrido × 17/11 útil", () => {
    // Pedido brasileiro recebido na terça 10/11/2026. Dias úteis: 11, 12, 13,
    // 16 e 17 (o 15/11 é domingo, e o 20/11 — Consciência Negra — está fora
    // desta janela).
    expect(limiarEmDiasCorridos("2026-11-10", 5)).toBe("2026-11-15"); // a conta antiga
    expect(limiarEmDiasUteis("2026-11-10", 5, FERIADOS_BR)).toBe("2026-11-17"); // a régua do due_at

    // O que o cron fazia: disparava no dia em que 5 dias CORRIDOS tinham
    // passado — domingo, dois dias antes de o marco de 5 dias ÚTEIS chegar.
    expect(disparaEm("2026-11-10", 5, FERIADOS_BR, "2026-11-15")).toBe(false);
    // E no dia do marco, sim.
    expect(disparaEm("2026-11-10", 5, FERIADOS_BR, "2026-11-17")).toBe(true);
  });

  it("o alarme de D+10 chegava 4 dias cedo: 24/09 corrido × 28/09 útil", () => {
    expect(limiarEmDiasCorridos("2026-09-14", 10)).toBe("2026-09-24"); // a conta antiga
    expect(limiarEmDiasUteis("2026-09-14", 10, FERIADOS_BR)).toBe("2026-09-28"); // o marco
    expect(disparaEm("2026-09-14", 10, FERIADOS_BR, "2026-09-24")).toBe(false);
    expect(disparaEm("2026-09-14", 10, FERIADOS_BR, "2026-09-28")).toBe(true);
  });

  it("não dispara ANTES do limiar nem um dia depois — dispara no dia dele", () => {
    // A varredura do dia anterior ao limiar até três dias depois: só o próprio
    // dia e os seguintes disparam, e nada antes.
    const limiar = "2026-11-17";
    const antes = ["2026-11-14", "2026-11-15", "2026-11-16"];
    for (const quando of antes) {
      expect(disparaEm("2026-11-10", 5, FERIADOS_BR, quando), quando).toBe(false);
    }
    for (const quando of [limiar, "2026-11-18", "2026-11-19", "2026-12-31"]) {
      expect(disparaEm("2026-11-10", 5, FERIADOS_BR, quando), quando).toBe(true);
    }
    // E o dia do limiar dispara do primeiro ao último minuto dele.
    for (const hora of [0, 6, 12, 18, 23]) {
      expect(disparaEm("2026-11-10", 5, FERIADOS_BR, limiar, hora), `${hora}h`).toBe(true);
    }
  });

  it("o dia ANTERIOR ao limiar, no último minuto, ainda não dispara", () => {
    expect(disparaEm("2026-11-10", 5, FERIADOS_BR, "2026-11-16", 23)).toBe(false);
    expect(disparaEm("2026-11-10", 5, FERIADOS_BR, "2026-11-17", 0)).toBe(true);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // O CALENDÁRIO É O DO PAÍS DA ORGANIZAÇÃO — e é o mesmo que grava `due_at`
  // ─────────────────────────────────────────────────────────────────────────
  it("o feriado móvel de Portugal entra na conta do limiar (2031)", () => {
    // Páscoa 2031: 13 de abril (Meeus/Jones/Butcher, conferido com a tabela do
    // US Census Bureau). Sexta-feira Santa = 11/04.
    const pascoa = pascoaDoAno(2031);
    expect(
      `${2031}-${String(pascoa.mes).padStart(2, "0")}-${String(pascoa.dia).padStart(2, "0")}`,
    ).toBe("2031-04-13");

    // Recebido segunda 07/04/2031, D+5 úteis: 08, 09, 10, [11 = Sexta-feira
    // Santa], 14, 15 → o 5.º dia útil é 15/04, não 14/04.
    expect(limiarEmDiasUteis("2031-04-07", 5, FERIADOS_PT)).toBe("2031-04-15");
    expect(disparaEm("2031-04-07", 5, FERIADOS_PT, "2031-04-14")).toBe(false);
    expect(disparaEm("2031-04-07", 5, FERIADOS_PT, "2031-04-15")).toBe(true);

    // A conta antiga (dias corridos) disparava no sábado 12/04 — três dias antes.
    expect(limiarEmDiasCorridos("2031-04-07", 5)).toBe("2031-04-12");
    expect(disparaEm("2031-04-07", 5, FERIADOS_PT, "2031-04-12")).toBe(false);
  });

  it("o MESMO pedido tem limiar diferente em Portugal e no Brasil — o calendário é da organização", () => {
    // Quarta 26/11/2031. 01/12 (Restauração da Independência) é feriado
    // PORTUGUÊS e não brasileiro: em Portugal o D+5 empurra para 04/12, no
    // Brasil é 03/12. Se a rota contasse com um calendário fixo, os dois
    // alarmes cairiam no mesmo dia e um deles estaria errado.
    expect(limiarEmDiasUteis("2031-11-26", 5, FERIADOS_PT)).toBe("2031-12-04");
    expect(limiarEmDiasUteis("2031-11-26", 5, FERIADOS_BR)).toBe("2031-12-03");
    expect(FERIADOS_PT.has("2031-12-01")).toBe(true);
    expect(FERIADOS_BR.has("2031-12-01")).toBe(false);
    expect(perfilDoPais("PT").calendario.feriados).toEqual(HOLIDAYS_PT_ISO);
    expect(perfilDoPais("BR").calendario.feriados).toEqual(HOLIDAYS_BR_ISO);
  });

  it("2032 com Sexta-feira Santa em março: o D+10 útil cai em 06/04", () => {
    // Páscoa 2032: 28 de março; Sexta-feira Santa 26/03; Corpo de Deus 27/05.
    // 22/03 recebido (segunda). D+10 úteis, pulando 26/03 (feriado):
    // 23,24,25,[26 feriado],29,30,31, 01,02,[03-04 fim de semana],05,06 → 06/04.
    expect(limiarEmDiasUteis("2032-03-22", 10, FERIADOS_PT)).toBe("2032-04-06");
    expect(disparaEm("2032-03-22", 10, FERIADOS_PT, "2032-04-06")).toBe(true);
    expect(disparaEm("2032-03-22", 10, FERIADOS_PT, "2032-04-05")).toBe(false);
    // A conta antiga: 01/04, cinco dias antes.
    expect(limiarEmDiasCorridos("2032-03-22", 10)).toBe("2032-04-01");
  });

  it("ano sem feriado móvel na janela: o limiar é só fim de semana", () => {
    // Setembro de 2026 em Portugal: nenhum móvel por perto (Páscoa foi em
    // abril), então o D+5 de uma segunda é a segunda seguinte.
    expect(limiarEmDiasUteis("2026-09-14", 5, FERIADOS_PT)).toBe("2026-09-21");
    expect(disparaEm("2026-09-14", 5, FERIADOS_PT, "2026-09-18")).toBe(false);
    expect(disparaEm("2026-09-14", 5, FERIADOS_PT, "2026-09-21")).toBe(true);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // FIM DE SEMANA
  // ─────────────────────────────────────────────────────────────────────────
  it("pedido recebido na sexta com D+1 vence na segunda, e o limiar não cai em fim de semana", () => {
    // Sexta 13/11/2026 + 1 dia útil = segunda 16/11 (o prazo nunca cai em
    // sábado nem domingo — `computeDueAt` só devolve dia útil).
    expect(limiarEmDiasUteis("2026-11-13", 1, FERIADOS_BR)).toBe("2026-11-16");
    expect(disparaEm("2026-11-13", 1, FERIADOS_BR, "2026-11-14")).toBe(false); // sábado
    expect(disparaEm("2026-11-13", 1, FERIADOS_BR, "2026-11-15")).toBe(false); // domingo
    expect(disparaEm("2026-11-13", 1, FERIADOS_BR, "2026-11-16")).toBe(true); // segunda
  });

  it("nenhum limiar destes 101 anos cai em sábado ou domingo", () => {
    // A propriedade que faz o alarme nunca nascer num dia em que o DPO não
    // trabalha: o limiar é o dia que `computeDueAt` devolve, e ele só devolve
    // dia útil. Varre o começo de cada mês de 2026 a 2126 nos dois calendários.
    for (const feriados of [FERIADOS_BR, FERIADOS_PT]) {
      for (let ano = 2026; ano <= 2126; ano++) {
        for (let mes = 1; mes <= 12; mes++) {
          const recebido = `${ano}-${String(mes).padStart(2, "0")}-01`;
          const dow = dia(limiarEmDiasUteis(recebido, 5, feriados)).getUTCDay();
          expect(dow, `${recebido}`).toBeGreaterThan(0);
          expect(dow, `${recebido}`).toBeLessThan(6);
        }
      }
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // OS PRAZOS DE 2026 NÃO MUDARAM — nem os de 2031/2032
  // ─────────────────────────────────────────────────────────────────────────
  it("os prazos de 2026 continuam os mesmos valores de antes (#2346 não mexe no prazo)", () => {
    // Os valores são os da `main` de 11/12/2026, os mesmos que
    // `tests/unit/lgpd-sla.test.ts` e `tests/unit/perfil-portugal.test.ts` já
    // travavam: o conserto é do LIMIAR do alarme, não da régua do prazo.
    expect(limiarEmDiasUteis("2026-09-14", 15, FERIADOS_BR)).toBe("2026-10-05");
    expect(limiarEmDiasUteis("2026-04-29", 15, FERIADOS_BR)).toBe("2026-05-21"); // pula 01/05
    expect(limiarEmDiasUteis("2026-12-23", 15, FERIADOS_BR)).toBe("2027-01-15"); // Natal + Ano Novo
    expect(limiarEmDiasUteis("2026-02-13", 15, FERIADOS_BR)).toBe("2026-03-10"); // pula Carnaval
    expect(limiarEmDiasUteis("2026-09-14", 7, FERIADOS_PT)).toBe("2026-09-23");
    expect(limiarEmDiasUteis("2026-12-01", 7, FERIADOS_PT)).toBe("2026-12-14");
    // Pedido português na segunda de Carnaval: o Carnaval é FACULTATIVO em
    // Portugal e não pula dia útil (a régua do #2410, mantida).
    expect(limiarEmDiasUteis("2026-02-16", 1, FERIADOS_PT)).toBe("2026-02-17");
  });

  it("o prazo de 2031/2032 que atravessa o móvel vence um dia depois do que venceria sem ele", () => {
    // 07/04/2031 + 7 úteis com a Sexta-feira Santa em 11/04 → 17/04. Sem o
    // feriado seria 16/04: é a diferença que o cálculo da Páscoa compra.
    expect(limiarEmDiasUteis("2031-04-07", 7, FERIADOS_PT)).toBe("2031-04-17");
    // Sexta-feira Santa de 2031 está no calendário e é sexta (dia útil).
    expect(FERIADOS_PT.has("2031-04-11")).toBe(true);
    expect(dia("2031-04-11").getUTCDay()).toBe(5);
    // 2032: Sexta-feira Santa 26/03 (sexta) e Corpo de Deus 27/05.
    expect(FERIADOS_PT.has("2032-03-26")).toBe(true);
    expect(FERIADOS_PT.has("2032-05-27")).toBe(true);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // A ROTA — o dente que pega a volta da conta em dias corridos
  // ─────────────────────────────────────────────────────────────────────────
  it("a rota conta o limiar por `limiarDeDiasUteisAtingido`, com o calendário da organização", () => {
    const fonte = codigoSemComentario(ROTA);
    expect(fonte).toContain("limiarDeDiasUteisAtingido(");
    expect(fonte).toContain("perfilDoPais(");
    expect(fonte).toContain("feriadosDoPais(");
    // A conta antiga: `5 * 86_400_000` / `10 * 86_400_000` no filtro.
    expect(fonte).not.toMatch(/[45]\s*\*\s*86_400_000/);
    expect(fonte).not.toMatch(/10\s*\*\s*86_400_000/);
    // E o limiar por tipo continua sendo 5 e 10 — o número não mudou.
    expect(numerosDoMapa(fonte, "LIMIAR_EM_DIAS_UTEIS")).toEqual({
      data_request: 5,
      redact: 10,
      store_redact: 10,
    });
  });

  it("o piso do prefiltro é um SUPERCONJUNTO do limiar em dias úteis", () => {
    // O prefiltro SQL corta por dias CORRIDOS; se ele cortasse no próprio
    // limiar, o caso de borda morria antes do laço: 5 dias úteis cabem em 4
    // dias corridos (segunda → sexta), então piso 5 perderia o alarme de sexta.
    const fonte = codigoSemComentario(ROTA);
    const pisos = numerosDoMapa(fonte, "PISO_EM_DIAS_CORRIDOS");
    expect(Object.keys(pisos).sort()).toEqual(["data_request", "redact", "store_redact"]);

    /** O MENOR intervalo em dias corridos que N dias úteis podem ocupar. */
    const menorIntervalo = (diasUteis: number, feriados: Set<string>): number => {
      let menor = Number.POSITIVE_INFINITY;
      for (let ms = dia("2026-01-01").getTime(); ms <= dia("2027-12-31").getTime(); ms += DIA_MS) {
        const inicio = new Date(ms);
        const fim = computeDueAt(inicio, diasUteis, feriados);
        menor = Math.min(menor, Math.round((fim.getTime() - inicio.getTime()) / DIA_MS));
      }
      return menor;
    };

    for (const feriados of [FERIADOS_BR, FERIADOS_PT]) {
      for (const [tipo, dias] of Object.entries({ data_request: 5, redact: 10 })) {
        const piso = pisos[tipo];
        expect(piso, `${tipo} sem piso`).toBeGreaterThan(0);
        expect(
          piso,
          `${tipo}: piso ${piso} > menor intervalo ${menorIntervalo(dias, feriados)}`,
        ).toBeLessThanOrEqual(menorIntervalo(dias, feriados));
      }
    }
  });

  it("data ilegível não vira alarme — o silêncio é o lado seguro", () => {
    const agora = new Date("2026-11-20T12:00:00.000Z");
    for (const invalido of [null, undefined, "", "não-é-data"]) {
      expect(limiarDeDiasUteisAtingido(invalido, 5, agora, FERIADOS_BR)).toBe(false);
    }
  });
});
