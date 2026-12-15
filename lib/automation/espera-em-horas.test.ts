import { describe, expect, it } from "vitest";

import {
  DIAS_MIN,
  HORAS_MAX,
  HORAS_MIN,
  ancoraDaEsperaDoCliente,
  ancoraDoSilencio,
  chaveDeDisparoTemporal,
  configDoSilencio,
  janelaDoSilencio,
  naoDisparadosTemporais,
} from "./gatilhos-de-tempo";

/**
 * #5356 (parte 2) — a ESPERA DO CLIENTE em horas.
 *
 * O defeito: o card chega ao topo da faixa de nota, o cliente está esperando há
 * horas, e nada acontece — `dias` só aceita inteiro e `DIAS_MIN` é 1, então a
 * primeira janela possível era 24h. Aqui se prova que 12h já move, que a
 * medição é a última mensagem de ENTRADA, e que o piso de `dias` continua de pé
 * (o anti-flood não foi afrouxado para caber a hora).
 */

const AGORA = new Date("2026-09-25T12:00:00.000Z");
const horasAtras = (n: number, minutos = 0) =>
  new Date(AGORA.getTime() - n * 3_600_000 - minutos * 60_000).toISOString();

describe("configuração da janela em horas", () => {
  it("lê a espera do cliente em horas, sem dias", () => {
    expect(configDoSilencio({ horas: 12, direcao: "do_cliente" })).toEqual({
      dias: null,
      horas: 12,
      direcao: "do_cliente",
      pipeline_id: null,
      proteger_pela_agenda: false,
    });
  });

  it("aceita os extremos 12 e 72 e recusa fora da faixa", () => {
    expect(configDoSilencio({ horas: HORAS_MIN, direcao: "do_cliente" })?.horas).toBe(12);
    expect(configDoSilencio({ horas: HORAS_MAX, direcao: "do_cliente" })?.horas).toBe(72);
    expect(configDoSilencio({ horas: 11, direcao: "do_cliente" })).toBeNull();
    expect(configDoSilencio({ horas: 73, direcao: "do_cliente" })).toBeNull();
    expect(configDoSilencio({ horas: 12.5, direcao: "do_cliente" })).toBeNull();
    expect(configDoSilencio({ horas: 0, direcao: "do_cliente" })).toBeNull();
  });

  it("só a espera do cliente aceita horas", () => {
    expect(configDoSilencio({ horas: 24, direcao: "do_cliente" })?.horas).toBe(24);
    // Cobrança da equipe segue em dias: 12h de silêncio da equipe é ruído.
    expect(configDoSilencio({ horas: 24, direcao: "da_equipe" })).toBeNull();
    // `qualquer` mede last_message_at, que o envio da própria automação reabre:
    // em horas, a regra mandaria mensagem a cada 12h no mesmo contato.
    expect(configDoSilencio({ horas: 12, direcao: "qualquer" })).toBeNull();
    expect(configDoSilencio({ dias: 1, direcao: "qualquer" })?.dias).toBe(1);
  });

  it("recusa dias e horas juntos, e recusa os dois vazios", () => {
    expect(configDoSilencio({ dias: 1, horas: 24, direcao: "do_cliente" })).toBeNull();
    expect(configDoSilencio({ direcao: "do_cliente" })).toBeNull();
    expect(
      configDoSilencio({ dias: null, horas: null, direcao: "do_cliente" }),
    ).toBeNull();
  });

  it("NÃO afrouxa o piso anti-flood dos dias", () => {
    // O piso continua 1 dia: nada abaixo disso é regra em dias. A hora vive na
    // unidade dela, não como fração de dia.
    expect(DIAS_MIN).toBe(1);
    expect(configDoSilencio({ dias: 0, direcao: "do_cliente" })).toBeNull();
    expect(configDoSilencio({ dias: 1, direcao: "do_cliente" })?.dias).toBe(1);
  });

  it("a janela sai na unidade da regra", () => {
    expect(janelaDoSilencio(configDoSilencio({ horas: 12, direcao: "do_cliente" })!)).toEqual({
      unidade: "horas",
      valor: 12,
    });
    expect(janelaDoSilencio(configDoSilencio({ dias: 2, direcao: "do_cliente" })!)).toEqual({
      unidade: "dias",
      valor: 2,
    });
  });
});

describe("a âncora da espera do cliente", () => {
  it("dispara quando a última entrada atingiu o teto da janela", () => {
    expect(ancoraDaEsperaDoCliente(horasAtras(12), AGORA, 12)).toBe(horasAtras(12));
    expect(ancoraDaEsperaDoCliente(horasAtras(13), AGORA, 12)).toBe(horasAtras(13));
    expect(ancoraDaEsperaDoCliente(horasAtras(72), AGORA, 72)).toBe(horasAtras(72));
  });

  it("espera o teto: 11h59 numa janela de 12h ainda não move", () => {
    expect(ancoraDaEsperaDoCliente(horasAtras(11, 59), AGORA, 12)).toBeNull();
    expect(ancoraDaEsperaDoCliente(horasAtras(12, 1), AGORA, 12)).toBe(horasAtras(12, 1));
  });

  it("sem mensagem de entrada não há espera de cliente a medir", () => {
    // Quem nunca falou é o caso "nunca respondeu" (outra parte da família):
    // cair no nascimento do negócio aqui trataria contato nunca abordado como
    // cliente esperando — o defeito da #5347.
    expect(ancoraDaEsperaDoCliente(null, AGORA, 12)).toBeNull();
    expect(ancoraDaEsperaDoCliente("", AGORA, 12)).toBeNull();
    expect(ancoraDaEsperaDoCliente("não é data", AGORA, 12)).toBeNull();
  });

  it("12 horas de espera movem o card que 1 dia de janela deixaria parado", () => {
    // O contraste que a issue descreve: o cliente está a 13h de espera e a
    // regra em dias (piso de 1 dia) ainda não vê nada.
    const ultimaEntrada = horasAtras(13);
    expect(ancoraDaEsperaDoCliente(ultimaEntrada, AGORA, 12)).toBe(ultimaEntrada);
    const nascidoHa30Dias = new Date(AGORA.getTime() - 30 * 86_400_000).toISOString();
    expect(ancoraDoSilencio(ultimaEntrada, nascidoHa30Dias, AGORA, 1)).toBeNull();
  });
});

describe("o movimento é idempotente por episódio", () => {
  it("a mesma âncora não move duas vezes; entrada nova reabre o episódio", () => {
    const regra = "regra-espera";
    const lead = "lead-1";
    const ancora = ancoraDaEsperaDoCliente(horasAtras(13), AGORA, 12)!;
    const candidatos = [{ leadId: lead, ancora }];

    // Primeira rodada: o card anda.
    expect(naoDisparadosTemporais(candidatos, new Set(), regra)).toHaveLength(1);

    // Segunda rodada, mesma âncora: nada acontece (é o que impede flood).
    const jaEmitidos = new Set([chaveDeDisparoTemporal(regra, lead, ancora)]);
    expect(naoDisparadosTemporais(candidatos, jaEmitidos, regra)).toHaveLength(0);

    // O cliente falou de novo e voltou a esperar: âncora nova, episódio novo.
    const outraAncora = ancoraDaEsperaDoCliente(horasAtras(14), AGORA, 12)!;
    expect(
      naoDisparadosTemporais([{ leadId: lead, ancora: outraAncora }], jaEmitidos, regra),
    ).toHaveLength(1);
  });
});
