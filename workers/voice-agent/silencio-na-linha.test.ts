import { describe, expect, it } from "vitest";

import { limiteDeSilencioMs, VigiaDoSilencio } from "./silencio-na-linha";

describe("limiteDeSilencioMs", () => {
  it("sem variável, fica desligado", () => {
    expect(limiteDeSilencioMs(undefined)).toBeNull();
    expect(limiteDeSilencioMs("")).toBeNull();
    expect(limiteDeSilencioMs("   ")).toBeNull();
  });

  it("aceita de 5 a 120 segundos", () => {
    expect(limiteDeSilencioMs("5")).toBe(5_000);
    expect(limiteDeSilencioMs(" 10 ")).toBe(10_000);
    expect(limiteDeSilencioMs("120")).toBe(120_000);
  });

  it("valor ruim desliga, em vez de cortar ligação", () => {
    for (const ruim of ["0", "4", "121", "-10", "10s", "1.5", "dez"]) {
      expect(limiteDeSilencioMs(ruim)).toBeNull();
    }
  });
});

describe("VigiaDoSilencio", () => {
  function montar() {
    const relogio = { t: 0 };
    return { relogio, vigia: new VigiaDoSilencio(10_000, () => relogio.t) };
  }

  it("pergunta, se despede e desliga, um passo por prazo", () => {
    const { relogio, vigia } = montar();
    relogio.t = 9_999;
    expect(vigia.linhaQuieta()).toBeNull();
    relogio.t = 10_000;
    expect(vigia.linhaQuieta()).toBe("perguntar");
    expect(vigia.linhaQuieta()).toBeNull();
    relogio.t = 20_000;
    expect(vigia.linhaQuieta()).toBe("despedir");
    relogio.t = 30_000;
    expect(vigia.linhaQuieta()).toBe("desligar");
  });

  it("a fala da IA zera o relógio, mas não volta o passo", () => {
    const { relogio, vigia } = montar();
    relogio.t = 10_000;
    expect(vigia.linhaQuieta()).toBe("perguntar");
    relogio.t = 13_000;
    vigia.ocupada();
    relogio.t = 22_999;
    expect(vigia.linhaQuieta()).toBeNull();
    relogio.t = 23_000;
    expect(vigia.linhaQuieta()).toBe("despedir");
  });

  it("a pessoa falou: recomeça da pergunta", () => {
    const { relogio, vigia } = montar();
    relogio.t = 10_000;
    vigia.linhaQuieta();
    relogio.t = 15_000;
    vigia.pessoaFalou();
    relogio.t = 25_000;
    expect(vigia.linhaQuieta()).toBe("perguntar");
  });
});
