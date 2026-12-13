/**
 * A SEMANA DA GRADE É A DA ORGANIZAÇÃO, com o NAVEGADOR em qualquer fuso
 * (issue #1362 — a prova que o corpo da issue pede).
 *
 * ─── O que já estava consertado, e o que faltava ──────────────────────────
 *
 * O produto desenha no fuso resolvido desde o #1831 (`638c66dd1`), e o #1353
 * fechou a primeira pintura no servidor. O que NÃO existia era esta prova: a
 * cerca de `ancora-da-agenda-e-da-organizacao.test.ts` lê a FONTE (reprova quem
 * escrever `new Date()` de novo) e `grade-da-agenda-no-fuso-da-organizacao`
 * mede a POSIÇÃO da régua do "agora" e do card — nenhuma das duas mede a
 * SEMANA. Uma regressão em `diasDaSemanaDe` (a grade voltando a perguntar que
 * dia é hoje ao relógio do navegador) passaria pelas duas.
 *
 * ─── A armadilha que a medição tem de evitar ──────────────────────────────
 *
 * O fuso do "navegador" aqui é o TZ do PROCESSO. Se o caso rodasse só no fuso
 * do ambiente, ele seria a IDENTIDADE e passaria também com o defeito de volta
 * — exatamente o erro que a issue registra como já reprovado (passar a âncora
 * do servidor como prop não fecha, porque `domingo 00:00` em São Paulo é
 * `sábado 22:00` em UTC-5 e `startOfWeek` sobre esse instante cai na semana
 * anterior). Por isso cada caso TROCA o TZ, e a asserção de guarda confere que
 * a troca pegou: se o ambiente não mudar de fuso, o caso falha DIZENDO isso, em
 * vez de passar por vacuidade.
 *
 * Os fusos do navegador são `Etc/GMT±N` porque não têm horário de verão: o caso
 * mede o deslocamento, não a estação em que a suíte rodou. O sinal do nome é o
 * da convenção POSIX, invertido em relação ao UTC — `Etc/GMT+5` é UTC-5.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { GradeDaAgenda } from "@/components/agenda/GradeDaAgenda";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { ancoraLocalDoDia, diaDeHojeNoFuso, semanaSemente } from "@/lib/agenda/semana-semente";

const TZ_DO_AMBIENTE = process.env.TZ;
const ORG = "America/Sao_Paulo";

/** Navegador 5 horas ATRÁS de UTC, o mesmo deslocamento de Nova York no inverno. */
const UTC_MENOS_5 = "Etc/GMT+5";
/** Navegador 3 horas À FRENTE de UTC — Riade, Moscou. */
const UTC_MAIS_3 = "Etc/GMT-3";

/** Sábado 19/09/2026 22:00 em São Paulo — já é domingo 20/09 04:00 em UTC+3. */
const SABADO_A_NOITE = "2026-09-20T01:00:00Z";
/** Domingo 20/09/2026 00:00 em São Paulo — ainda sábado 19/09 22:00 em UTC-5. */
const VIRADA_DO_DOMINGO = "2026-09-20T03:00:00Z";

const SEMANA_ATE_O_SABADO = [
  "2026-09-13",
  "2026-09-14",
  "2026-09-15",
  "2026-09-16",
  "2026-09-17",
  "2026-09-18",
  "2026-09-19",
];
const SEMANA_DO_DOMINGO = [
  "2026-09-20",
  "2026-09-21",
  "2026-09-22",
  "2026-09-23",
  "2026-09-24",
  "2026-09-25",
  "2026-09-26",
];

afterEach(() => {
  cleanup();
  process.env.TZ = TZ_DO_AMBIENTE;
});

/**
 * Troca o fuso do "navegador" e devolve a hora de parede do instante nele.
 *
 * Node relê `TZ` a cada atribuição (`tzset`), então isto muda o relógio local
 * de verdade: `format(..., "yyyy-MM-dd")` e `startOfWeek` passam a enxergar o
 * fuso novo, que é o ponto do teste. Em plataforma onde a troca não pega
 * (Windows não suporta), `getHours()` continua o de antes e a guarda reprova.
 */
function navegadorEm(fuso: string, instante: string): number {
  process.env.TZ = fuso;
  return new Date(instante).getHours();
}

/** Desenha a semana como o CLIENTE monta: a DATA do servidor → âncora local. */
function desenhaSemana(instante: string): string[] {
  const agora = new Date(instante);
  const ancora = ancoraLocalDoDia(diaDeHojeNoFuso(agora, ORG));
  render(
    <GradeDaAgenda
      visao="semana"
      ancora={ancora}
      agora={agora}
      fuso={ORG}
      pessoas={[]}
      agendamentos={[]}
    />,
  );
  const colunas = screen
    .getAllByTestId(/^coluna-dia-/)
    .map((el) => el.getAttribute("data-testid")!.replace("coluna-dia-", ""));
  cleanup();
  return colunas;
}

describe("a semana da grade no fuso da organização", () => {
  it("navegador em UTC-5, organização em São Paulo: a semana é a de São Paulo", () => {
    const horaLocal = navegadorEm(UTC_MENOS_5, SABADO_A_NOITE);
    // Guarda: 22:00 em São Paulo são 20:00 em UTC-5, no mesmo sábado. Se o
    // relógio local não mudou, este caso não está provando nada.
    expect(horaLocal, "o TZ do processo não mudou — a troca de fuso não pegou").toBe(20);

    expect(desenhaSemana(SABADO_A_NOITE)).toEqual(SEMANA_ATE_O_SABADO);
  });

  it("navegador em UTC+3: a MESMA semana, mesmo já sendo domingo lá", () => {
    const horaLocal = navegadorEm(UTC_MAIS_3, SABADO_A_NOITE);
    // 22:00 em São Paulo são 04:00 de DOMINGO em UTC+3: o navegador já virou o
    // dia, e é justamente por isso que a âncora não pode sair do relógio dele.
    expect(horaLocal, "o TZ do processo não mudou — a troca de fuso não pegou").toBe(4);

    expect(desenhaSemana(SABADO_A_NOITE)).toEqual(SEMANA_ATE_O_SABADO);
  });

  it("os dois navegadores, nas duas pontas do mundo, desenham a MESMA semana", () => {
    navegadorEm(UTC_MENOS_5, SABADO_A_NOITE);
    const aOeste = desenhaSemana(SABADO_A_NOITE);
    navegadorEm(UTC_MAIS_3, SABADO_A_NOITE);
    const aLeste = desenhaSemana(SABADO_A_NOITE);

    expect(aOeste).toEqual(aLeste);
    // A semana é a de São Paulo (13–19), não a que cada relógio local abriria.
    expect(aOeste[0]).toBe("2026-09-13");
    expect(aOeste[6]).toBe("2026-09-19");
  });

  it("na virada de domingo (00:00 em São Paulo), o sábado do navegador não puxa a semana anterior", () => {
    const horaLocal = navegadorEm(UTC_MENOS_5, VIRADA_DO_DOMINGO);
    // 00:00 de domingo em São Paulo ainda é 22:00 de SÁBADO em UTC-5.
    expect(horaLocal, "o TZ do processo não mudou — a troca de fuso não pegou").toBe(22);

    expect(desenhaSemana(VIRADA_DO_DOMINGO)).toEqual(SEMANA_DO_DOMINGO);
  });

  it("navegador no MESMO fuso da organização: identidade, nada muda", () => {
    expect(navegadorEm(ORG, SABADO_A_NOITE)).toBe(22);
    expect(desenhaSemana(SABADO_A_NOITE)).toEqual(SEMANA_ATE_O_SABADO);

    expect(navegadorEm(ORG, VIRADA_DO_DOMINGO)).toBe(0);
    expect(desenhaSemana(VIRADA_DO_DOMINGO)).toEqual(SEMANA_DO_DOMINGO);
  });

  it("depois de hidratar, a grade desenha o que o SERVIDOR semeou", () => {
    navegadorEm(UTC_MENOS_5, VIRADA_DO_DOMINGO);

    // É esta a invariante que o #1353 não garante para quem está fora do fuso da
    // organização: a primeira pintura (servidor) e o primeiro render do cliente
    // têm de desenhar a MESMA semana. A comparação não precisa de aritmética de
    // fuso: o servidor semeia o domingo de abertura e o domingo seguinte
    // (exclusivo), e a grade tem de começar no primeiro e terminar no dia que
    // antecede o segundo.
    const { de, ate } = semanaSemente(new Date(VIRADA_DO_DOMINGO), ORG);
    const colunas = desenhaSemana(VIRADA_DO_DOMINGO);

    expect(colunas[0]).toBe(diaLocalISO(de, ORG));
    expect(diaLocalISO(ate, ORG)).toBe("2026-09-27");
    expect(colunas).toEqual(SEMANA_DO_DOMINGO);
  });
});
