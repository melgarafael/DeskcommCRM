/**
 * O AVISO AO LEAD EM FRANCÊS — a mesma régua de `aviso-ao-lead.test.ts`.
 *
 * O cliente lê o aviso no idioma da ORGANIZAÇÃO. Uma empresa
 * francófona grava o idioma como `fr` ou, vindo de outro caminho, como `fr-CA`:
 * as duas formas têm de cair nas frases em francês, e não no português.
 */
import { describe, expect, it } from "vitest";

import { textoDoAviso, type MotivoDoAviso } from "@/lib/escalacao/aviso-ao-lead";
import type { QuemPodeAssumir } from "@/lib/escalacao/disponibilidade";
import { normalizeCopy } from "@/lib/agent-engine/spinning/engine";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";

const MOTIVOS: MotivoDoAviso[] = ["pediu_humano", "suspeita_de_opt_out", "orcamento_de_ia", "outro"];
const ESTADOS: Array<{ rotulo: string; quem: QuemPodeAssumir | null }> = [
  { rotulo: "leitura falhou", quem: null },
  { rotulo: "instalação fresca", quem: { disponiveis: 0, total: 0 } },
  { rotulo: "fora de expediente", quem: { disponiveis: 0, total: 3 } },
  { rotulo: "com gente livre", quem: { disponiveis: 2, total: 3 } },
];
const CASOS = MOTIVOS.flatMap((motivo) => ESTADOS.map((estado) => ({ motivo, ...estado })));
const PALAVRAS_EM_FRANCES = /\b(vous|votre|une|personne|équipe)\b/i;
const PALAVRAS_EM_PORTUGUES = /\b(você|seu|sua|equipe|atendente|não|já|ninguém|aguarde)\b/i;

describe("o aviso sai em francês para organização em francês", () => {
  it.each(CASOS)("$motivo / $rotulo: francês de verdade, e não o português", ({ motivo, quem }) => {
    const fr = textoDoAviso(motivo, quem, "lead-1", "fr");
    expect(fr).not.toBe(textoDoAviso(motivo, quem, "lead-1", "pt-BR"));
    expect(fr).toMatch(PALAVRAS_EM_FRANCES);
    expect(fr).not.toMatch(PALAVRAS_EM_PORTUGUES);
    expect(fr).not.toContain("—");
  });

  it.each(CASOS)("$motivo / $rotulo: `fr-CA` cai no mesmo francês que `fr`", ({ motivo, quem }) => {
    expect(textoDoAviso(motivo, quem, "lead-1", "fr-CA")).toBe(textoDoAviso(motivo, quem, "lead-1", "fr"));
  });

  it.each(CASOS)("$motivo / $rotulo: ao menos 3 redações entre 50 leads", ({ motivo, quem }) => {
    const textos = new Set(Array.from({ length: 50 }, (_, i) => textoDoAviso(motivo, quem, `lead-${i}`, "fr")));
    expect(textos.size).toBeGreaterThanOrEqual(3);
  });

  it("não cabe na isenção do spinning, como o português e o espanhol (o desarme segue necessário)", () => {
    for (const motivo of MOTIVOS) {
      const t = normalizeCopy(textoDoAviso(motivo, null, "lead-1", "fr"));
      expect(t.length, motivo).toBeGreaterThan(SPINNING_DEFAULTS.allowlistMaxLength);
    }
  });

  it("o estado da equipe muda o fecho em francês", () => {
    const fechos = new Set(ESTADOS.slice(1).map(({ quem }) => textoDoAviso("outro", quem, "lead-1", "fr")));
    expect(fechos.size).toBe(3);
  });

  it("quem pediu para parar não recebe convite para esperar", () => {
    for (const { quem, rotulo } of ESTADOS) {
      const t = textoDoAviso("suspeita_de_opt_out", quem, "lead-1", "fr");
      expect(t, rotulo).toContain("J'ai transmis votre demande à une personne de l'équipe pour qu'elle la confirme.");
      expect(t, rotulo).not.toMatch(/patient|attend|file/i);
    }
  });
});
