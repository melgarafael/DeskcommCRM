import { describe, expect, it } from "vitest";

import { numeroDevePausar, saudacaoDoHorario, tempoDigitando, variarAbertura } from "./anti-ban";

const TARDE = new Date("2026-11-21T17:30:00Z"); // 14h30 em São Paulo
const FUSO = "America/Sao_Paulo";

function sequencia(...valores: number[]) {
  let i = 0;
  return () => valores[i++ % valores.length]!;
}

describe("variação da abertura", () => {
  it("a mesma mensagem curta sai diferente para leads diferentes, no horário certo", () => {
    const saidas = new Set<string>();
    for (let k = 0; k < 40; k++) saidas.add(variarAbertura("Boa tarde, tudo bem? 😊", { nome: "ana souza", agora: TARDE, fuso: FUSO }, sequencia(k / 40, ((k * 7) % 40) / 40, ((k * 13) % 40) / 40)));
    expect(saidas.size).toBeGreaterThan(10);
    for (const s of saidas) {
      expect(s).not.toMatch(/Bom dia|Boa noite/);
      expect(s).toMatch(/\?/);
    }
  });

  it("usa o primeiro nome só quando ele parece nome de gente", () => {
    const comNome = variarAbertura("Oi, tudo bem?", { nome: "JOÃO LTDA", agora: TARDE, fuso: FUSO }, () => 0);
    expect(comNome).not.toMatch(/LTDA|João/);
    expect(variarAbertura("Oi, tudo bem?", { nome: "carla", agora: TARDE, fuso: FUSO }, () => 0)).toContain("Carla");
  });

  it("mantém o resto da mensagem como foi escrito", () => {
    const s = variarAbertura("Bom dia, tudo bem? Vi seu restaurante no Google e queria te mostrar uma ideia.", { agora: TARDE, fuso: FUSO }, () => 0.5);
    expect(s).toMatch(/Vi seu restaurante no Google e queria te mostrar uma ideia\.$/);
    expect(s.startsWith("Bom dia")).toBe(false);
  });

  it("quem já escreveu variações decide sozinho; texto sem saudação não muda", () => {
    expect(variarAbertura("{Oi|Olá}, tudo bem?", { agora: TARDE, fuso: FUSO })).toBe("{Oi|Olá}, tudo bem?");
    expect(variarAbertura("Temos uma proposta para você.", { agora: TARDE, fuso: FUSO })).toBe("Temos uma proposta para você.");
  });

  it("saudação pelo fuso do canal", () => {
    expect(saudacaoDoHorario(new Date("2026-11-21T12:00:00Z"), FUSO)).toBe("Bom dia");
    expect(saudacaoDoHorario(TARDE, FUSO)).toBe("Boa tarde");
    expect(saudacaoDoHorario(new Date("2026-11-21T23:00:00Z"), FUSO)).toBe("Boa noite");
  });
});

describe("digitando e pausa do número", () => {
  it("digitando entre 2,5 s e 7 s, maior para texto maior", () => {
    expect(tempoDigitando("Oi", () => 0.5)).toBeGreaterThanOrEqual(2500);
    expect(tempoDigitando("x".repeat(500), () => 0.5)).toBeLessThanOrEqual(7000);
    expect(tempoDigitando("x".repeat(60), () => 0.5)).toBeGreaterThan(tempoDigitando("Oi", () => 0.5));
  });

  it("três falhas de entrega seguidas pausam o número; uma entrega no meio zera", () => {
    const f = { status: "failed", erro: "ack_error" };
    const ok = { status: "sent", erro: null };
    expect(numeroDevePausar([f, f, f, ok])).toBe(true);
    expect(numeroDevePausar([f, ok, f, f])).toBe(false);
    // "Sem WhatsApp" não saiu do número: não conta como falha dele.
    expect(numeroDevePausar([f, { status: "failed", erro: "sem_whatsapp" }, f, ok])).toBe(false);
  });
});
