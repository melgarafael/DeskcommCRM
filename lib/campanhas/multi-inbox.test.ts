import { describe, expect, it } from "vitest";

import { decidirInbox, inboxesNumerados, intervaloSorteado, lerMetas, resolverSpintax } from "./multi-inbox";

const livre = (sessionId: string, podeAgora = true) => ({ sessionId, folgaDoDia: null, podeAgora, ultimoEnvio: null });
const metas = [
  { channel_session_id: "a", meta: 2 },
  { channel_session_id: "b", meta: 1 },
];
const base = { metas, disponiveis: [livre("a"), livre("b")], dono: null };

describe("decidirInbox", () => {
  it("reparte entre os inboxes pela proporção da meta (nenhum número esgota sozinho)", () => {
    expect(decidirInbox({ ...base, enviadosHoje: new Map() })).toEqual({ tipo: "enviar", sessionId: "a" });
    expect(decidirInbox({ ...base, enviadosHoje: new Map([["a", 1]]) })).toEqual({ tipo: "enviar", sessionId: "b" });
    expect(decidirInbox({ ...base, enviadosHoje: new Map([["a", 1], ["b", 1]]) })).toEqual({ tipo: "enviar", sessionId: "a" });
  });

  it("todos cheios: a fila espera amanhã", () => {
    expect(decidirInbox({ ...base, enviadosHoje: new Map([["a", 2], ["b", 1]]) })).toEqual({ tipo: "todas_cheias" });
  });

  it("o número da vez ainda no intervalo: o próximo com vaga fala no lugar dele", () => {
    expect(decidirInbox({ ...base, disponiveis: [livre("a", false), livre("b")], enviadosHoje: new Map() })).toEqual({ tipo: "enviar", sessionId: "b" });
  });

  it("todos com vaga ainda no intervalo: espera", () => {
    expect(decidirInbox({ ...base, disponiveis: [livre("a", false), livre("b", false)], enviadosHoje: new Map() })).toEqual({ tipo: "esperar" });
  });

  it("número desconectado não trava: segue no próximo", () => {
    expect(decidirInbox({ ...base, disponiveis: [livre("b")], enviadosHoje: new Map() })).toEqual({ tipo: "enviar", sessionId: "b" });
  });

  it("lead que já é de um inbox nunca sai por outro", () => {
    expect(decidirInbox({ ...base, dono: "b", enviadosHoje: new Map() })).toEqual({ tipo: "enviar", sessionId: "b" });
    expect(decidirInbox({ ...base, dono: "b", enviadosHoje: new Map([["b", 1]]) })).toEqual({ tipo: "dono_cheio" });
    expect(decidirInbox({ ...base, dono: "z", enviadosHoje: new Map() })).toEqual({ tipo: "pular" });
  });
});

describe("intervaloSorteado", () => {
  it("fica dentro da faixa, varia entre mensagens e não muda entre rodadas", () => {
    const valores = Array.from({ length: 200 }, (_, i) => intervaloSorteado(90, 240, 1_700_000_000_000 + i * 97_000));
    expect(valores.every((v) => v >= 90 && v <= 240)).toBe(true);
    expect(new Set(valores).size).toBeGreaterThan(30);
    expect(intervaloSorteado(90, 240, 123456)).toBe(intervaloSorteado(90, 240, 123456));
  });
  it("mínimo igual ao máximo é intervalo fixo", () => {
    expect(intervaloSorteado(60, 60, 5)).toBe(60);
  });
});

describe("resolverSpintax", () => {
  it("escolhe uma opção e não toca nas variáveis", () => {
    expect(resolverSpintax('{Oi|Olá} {{nome|"tudo bem"}}', () => 0.99)).toBe('Olá {{nome|"tudo bem"}}');
    expect(resolverSpintax("{{primeiro_nome}} sem spin", () => 0)).toBe("{{primeiro_nome}} sem spin");
  });
});

describe("lerMetas e numeração", () => {
  it("ignora o inválido", () => {
    expect(lerMetas(null)).toBeNull();
    expect(lerMetas([{ channel_session_id: "a", meta: 0 }])).toBeNull();
    expect(lerMetas([{ channel_session_id: "a", meta: 90 }])).toEqual([{ channel_session_id: "a", meta: 90 }]);
  });
  it("o mais antigo é o Inbox 1, e ligação não é inbox", () => {
    const r = inboxesNumerados([
      { id: "b", created_at: "2026-11-06", provider: "waha" },
      { id: "v", created_at: "2026-11-01", provider: "wacalls" },
      { id: "a", created_at: "2026-11-05", provider: "waha" },
    ]);
    expect(r.map((c) => [c.id, c.numero])).toEqual([["a", 1], ["b", 2]]);
  });
});
