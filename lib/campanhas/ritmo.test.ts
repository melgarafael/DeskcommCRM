import { describe, expect, it } from "vitest";

import {
  conferirIntervalo,
  esperaDestaVez,
  horaLocal,
  podeMandarAgora,
  proximaTentativa,
  type RitmoDaCampanha,
} from "./ritmo";

const FUSO = "America/Sao_Paulo";
/** 10h em São Paulo (UTC-3). */
const DEZ_DA_MANHA = new Date("2026-09-18T13:00:00.000Z");
/** 23h em São Paulo. */
const ONZE_DA_NOITE = new Date("2026-09-19T02:00:00.000Z");

const SEM_RITMO: RitmoDaCampanha = {
  intervaloSegundos: null,
  janelaInicioHora: null,
  janelaFimHora: null,
  tetoDiario: null,
  tetoHorario: null,
};

const PARADO = { ultimoEnvio: null, enviadasHoje: 0, enviadasNaUltimaHora: 0 };

describe("ritmo próprio da campanha", () => {
  it("sem configuração nenhuma, não veta: quem não configurou herda o canal", () => {
    expect(podeMandarAgora(SEM_RITMO, PARADO, DEZ_DA_MANHA, FUSO)).toEqual({ pode: true });
  });

  it("teto diário fecha o dia", () => {
    const r = podeMandarAgora(
      { ...SEM_RITMO, tetoDiario: 30 },
      { ...PARADO, enviadasHoje: 30 },
      DEZ_DA_MANHA,
      FUSO,
    );
    expect(r.pode).toBe(false);
    if (!r.pode) expect(r.motivo).toBe("teto_diario");
  });

  it("teto horário segura sem fechar o dia", () => {
    const r = podeMandarAgora(
      { ...SEM_RITMO, tetoHorario: 10 },
      { ...PARADO, enviadasNaUltimaHora: 10 },
      DEZ_DA_MANHA,
      FUSO,
    );
    expect(r.pode).toBe(false);
    if (!r.pode) expect(r.motivo).toBe("teto_horario");
  });

  it("a janela é avaliada no FUSO do canal, não no do servidor", () => {
    const ritmo = { ...SEM_RITMO, janelaInicioHora: 8, janelaFimHora: 20 };
    expect(podeMandarAgora(ritmo, PARADO, DEZ_DA_MANHA, FUSO)).toEqual({ pode: true });
    const fora = podeMandarAgora(ritmo, PARADO, ONZE_DA_NOITE, FUSO);
    expect(fora.pode).toBe(false);
    if (!fora.pode) expect(fora.motivo).toBe("fora_da_janela");
    // Mesmo instante, outro fuso: 02h em UTC também está fora, mas 23h em SP
    // seria DENTRO de uma janela até 24 — a régua tem de ser o fuso pedido.
    expect(horaLocal(ONZE_DA_NOITE, FUSO)).toBe(23);
    expect(horaLocal(ONZE_DA_NOITE, "UTC")).toBe(2);
  });

  it("a hora de FIM é exclusiva: às 20h em punto já está fora de 8h-20h", () => {
    const vinteEmPunto = new Date("2026-09-18T23:00:00.000Z");
    const r = podeMandarAgora(
      { ...SEM_RITMO, janelaInicioHora: 8, janelaFimHora: 20 },
      PARADO,
      vinteEmPunto,
      FUSO,
    );
    expect(r.pode).toBe(false);
  });

  it("intervalo mínimo conta do último envio", () => {
    const ritmo = { ...SEM_RITMO, intervaloSegundos: 300 };
    const ha100s = new Date(DEZ_DA_MANHA.getTime() - 100_000);
    const r = podeMandarAgora(ritmo, { ...PARADO, ultimoEnvio: ha100s }, DEZ_DA_MANHA, FUSO);
    expect(r.pode).toBe(false);
    if (!r.pode) {
      expect(r.motivo).toBe("intervalo");
      expect(r.detalhe).toContain("200s");
    }
    const ha400s = new Date(DEZ_DA_MANHA.getTime() - 400_000);
    expect(podeMandarAgora(ritmo, { ...PARADO, ultimoEnvio: ha400s }, DEZ_DA_MANHA, FUSO).pode).toBe(true);
  });

  it("primeiro envio do dia não espera intervalo nenhum", () => {
    const ritmo = { ...SEM_RITMO, intervaloSegundos: 3600 };
    expect(podeMandarAgora(ritmo, PARADO, DEZ_DA_MANHA, FUSO).pode).toBe(true);
  });

  it("o teto diário é verificado ANTES da janela — 'hoje acabou' é mais útil que 'fora do horário'", () => {
    const r = podeMandarAgora(
      { ...SEM_RITMO, tetoDiario: 5, janelaInicioHora: 8, janelaFimHora: 20 },
      { ...PARADO, enviadasHoje: 5 },
      ONZE_DA_NOITE,
      FUSO,
    );
    expect(r.pode).toBe(false);
    if (!r.pode) expect(r.motivo).toBe("teto_diario");
  });

  it("espera não é falha: cada motivo devolve um horário para tentar de novo", () => {
    const agora = DEZ_DA_MANHA;
    expect(proximaTentativa({ pode: true }, agora)).toBeNull();
    const intervalo = proximaTentativa({ pode: false, motivo: "intervalo", detalhe: "" }, agora)!;
    const janela = proximaTentativa({ pode: false, motivo: "fora_da_janela", detalhe: "" }, agora)!;
    expect(intervalo.getTime()).toBeGreaterThan(agora.getTime());
    // Quem espera a janela não precisa ser reconsultado de minuto em minuto.
    expect(janela.getTime()).toBeGreaterThan(intervalo.getTime());
  });
});

describe("A27 — a espera varia entre o mínimo e o máximo", () => {
  const COM_FAIXA: RitmoDaCampanha = { ...SEM_RITMO, intervaloSegundos: 60, intervaloMaxSegundos: 300, semente: "camp-1" };
  const ultimo = (i: number) => new Date(DEZ_DA_MANHA.getTime() + i * 60_000);

  it("sem máximo (ou máximo menor ou igual ao mínimo), a espera é o mínimo, como sempre foi", () => {
    expect(esperaDestaVez({ ...SEM_RITMO, intervaloSegundos: 60 }, DEZ_DA_MANHA)).toBe(60);
    expect(esperaDestaVez({ ...SEM_RITMO, intervaloSegundos: 60, intervaloMaxSegundos: null }, DEZ_DA_MANHA)).toBe(60);
    expect(esperaDestaVez({ ...SEM_RITMO, intervaloSegundos: 60, intervaloMaxSegundos: 60 }, DEZ_DA_MANHA)).toBe(60);
    expect(esperaDestaVez({ ...SEM_RITMO, intervaloSegundos: 60, intervaloMaxSegundos: 30 }, DEZ_DA_MANHA)).toBe(60);
  });

  it("sem mínimo não há espera nenhuma", () => {
    expect(esperaDestaVez({ ...SEM_RITMO, intervaloMaxSegundos: 300 }, DEZ_DA_MANHA)).toBe(0);
  });

  it("a espera fica sempre dentro da faixa e cobre a faixa inteira", () => {
    const vistas = new Set<number>();
    for (let i = 0; i < 4000; i += 1) {
      const e = esperaDestaVez(COM_FAIXA, ultimo(i));
      expect(e).toBeGreaterThanOrEqual(60);
      expect(e).toBeLessThanOrEqual(300);
      vistas.add(e);
    }
    expect(vistas.has(60) && vistas.has(300)).toBe(true);
    expect(vistas.size).toBeGreaterThan(200);
  });

  it("é fixa para o mesmo envio: a rodada de cada minuto vê a mesma espera", () => {
    const a = esperaDestaVez(COM_FAIXA, ultimo(7));
    for (let i = 0; i < 20; i += 1) expect(esperaDestaVez(COM_FAIXA, ultimo(7))).toBe(a);
  });

  it("campanhas diferentes não andam no mesmo compasso", () => {
    const outra = { ...COM_FAIXA, semente: "camp-2" };
    const iguais = Array.from({ length: 200 }, (_, i) => esperaDestaVez(COM_FAIXA, ultimo(i)) === esperaDestaVez(outra, ultimo(i))).filter(Boolean).length;
    expect(iguais).toBeLessThan(20);
  });

  it("podeMandarAgora usa a espera sorteada, e não o mínimo", () => {
    const ult = ultimo(3);
    const espera = esperaDestaVez(COM_FAIXA, ult);
    expect(espera).toBeGreaterThan(60); // com esta semente e este instante cai acima do mínimo
    const estado = { ...PARADO, ultimoEnvio: ult };
    const antes = new Date(ult.getTime() + (espera - 1) * 1000);
    const depois = new Date(ult.getTime() + espera * 1000);
    expect(podeMandarAgora(COM_FAIXA, estado, antes, FUSO)).toMatchObject({ pode: false, motivo: "intervalo" });
    expect(podeMandarAgora(COM_FAIXA, estado, depois, FUSO)).toEqual({ pode: true });
  });

  it("conferirIntervalo: máximo só com mínimo, e nunca abaixo dele", () => {
    expect(conferirIntervalo(60, null)).toBeNull();
    expect(conferirIntervalo(null, null)).toBeNull();
    expect(conferirIntervalo(60, 60)).toBeNull();
    expect(conferirIntervalo(60, 300)).toBeNull();
    expect(conferirIntervalo(null, 300)).toMatch(/preencha também o mínimo/);
    expect(conferirIntervalo(60, 30)).toMatch(/não pode ser menor/);
  });
});
