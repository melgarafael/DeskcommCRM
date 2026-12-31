/**
 * #4409 — o gatilho de ligação perdida só é OFERECIDO a quem tem telefonia.
 *
 * A telefonia vem desligada por padrão; sem ela o worker de voz não roda e
 * `voice_call.missed` nunca dispara. A régua é a mesma de `acaoOferecida`: a
 * capacidade ligada mostra, a desligada esconde, e o gatilho já gravado na
 * regra continua na lista.
 *
 * SABOTAGEM: apagar a linha `"voice_call.missed": "telefonia"` de
 * `CAPACIDADE_DO_GATILHO` deixa o caso "sem telefonia" vermelho.
 */
import { describe, expect, it } from "vitest";

import { TRIGGER_EVENTS } from "@/lib/schemas/webhooks";
import { CAPACIDADE_DO_GATILHO, gatilhoOferecido, MODULO_DO_GATILHO } from "./labels";

describe("gatilhoOferecido", () => {
  it("sem telefonia, a ligação perdida não aparece", () => {
    expect(gatilhoOferecido("voice_call.missed", [])).toBe(false);
    expect(gatilhoOferecido("voice_call.missed", undefined)).toBe(false);
    expect(gatilhoOferecido("voice_call.missed", ["propostas"])).toBe(false);
  });

  it("com telefonia, a ligação perdida aparece", () => {
    expect(gatilhoOferecido("voice_call.missed", ["telefonia"])).toBe(true);
  });

  it("a regra que já grava o gatilho continua mostrando-o", () => {
    expect(gatilhoOferecido("voice_call.missed", [], "voice_call.missed")).toBe(true);
  });

  it("sem módulo yampi, os gatilhos de checkout não aparecem; com módulo yampi, aparecem", () => {
    expect(gatilhoOferecido("order.created", [], undefined, [])).toBe(false);
    expect(gatilhoOferecido("cart.abandoned", [], undefined, [])).toBe(false);
    expect(gatilhoOferecido("order.created", [], undefined, ["yampi"])).toBe(true);
    expect(gatilhoOferecido("cart.abandoned", [], "cart.abandoned", [])).toBe(true);
  });

  it("#4075 — sem conta social conectada, o comentário do Instagram não aparece", () => {
    expect(gatilhoOferecido("instagram.comment", [])).toBe(false);
    expect(gatilhoOferecido("instagram.comment", ["telefonia"])).toBe(false);
    expect(gatilhoOferecido("instagram.comment", ["rede_social"])).toBe(true);
    expect(gatilhoOferecido("instagram.comment", [], "instagram.comment")).toBe(true);
  });

  it("hotelaria (T5) — sem a capacidade, os sete gatilhos da estadia não aparecem", () => {
    expect(gatilhoOferecido("hotelaria.checkin", [])).toBe(false);
    expect(gatilhoOferecido("hotelaria.data_da_estadia", ["telefonia"])).toBe(false);
    expect(gatilhoOferecido("hotelaria.data_da_estadia", ["hotelaria"])).toBe(true);
    expect(gatilhoOferecido("hotelaria.checkin", [], "hotelaria.checkin")).toBe(true);
  });

  it("os gatilhos sem capacidade nem módulo aparecem para todo mundo", () => {
    // A lista dos que TÊM capacidade ou módulo é a própria tabela — os de cima,
    // os da hotelaria e os da Yampi. Gatilho novo sem nenhum dos dois continua
    // sendo de todo mundo.
    const outros = TRIGGER_EVENTS.filter((ev) => !CAPACIDADE_DO_GATILHO[ev] && !MODULO_DO_GATILHO[ev]);
    expect(outros).toContain("lead.created");
    expect(outros).not.toContain("voice_call.missed");
    expect(outros).not.toContain("order.created");
    for (const ev of outros) expect(gatilhoOferecido(ev, [])).toBe(true);
  });
});
