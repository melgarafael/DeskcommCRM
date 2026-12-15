import { describe, expect, it } from "vitest";

import { PISOS, razaoDeContraste } from "@/lib/branding/contraste";

import { TEMPLATES } from "./catalogo";

/**
 * O BOTÃO LIGADO USA UM VÉU DE 10% DA COR DE MARCA (`bg-accent/10`) COM TEXTO NORMAL.
 *
 * A promessa: o texto normal continua passando 4,5:1 sobre o fundo e a superfície do tema
 * com esse véu por cima — para a semente de cada template E para marcas extremas
 * (preto, branco, amarelo, vermelho), que são as que mais afastam o fundo do tom do tema.
 * Por isso o texto do ligado é `text-text`, e não `text-accent`: o par texto-da-marca sobre
 * véu-da-marca não tem medição e numa marca clara perderia a leitura.
 */

const VEU = 0.1;
const MARCAS_EXTREMAS = ["#000000", "#ffffff", "#ffd400", "#ff0000", "#00b140"];

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`cor fora do formato #rrggbb: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function comVeu(fundo: string, marca: string): string {
  const f = rgb(fundo);
  const m = rgb(marca);
  const mix = f.map((c, i) => Math.round(c * (1 - VEU) + m[i]! * VEU));
  return `#${mix.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

describe("botão ligado: o texto normal passa 4,5:1 sobre o véu de 10% da marca", () => {
  for (const t of TEMPLATES) {
    for (const modo of ["claro", "escuro"] as const) {
      const c = t.cores[modo];
      it(`${t.nome} · ${modo}: semente do template e marcas extremas`, () => {
        for (const marca of [c.acento, ...MARCAS_EXTREMAS]) {
          for (const base of [c.fundo, c.superficie, c.elevada]) {
            const fundo = comVeu(base, marca);
            expect(
              razaoDeContraste(c.texto, fundo),
              `${t.nome}/${modo}: texto sobre ${base} com véu ${marca}`,
            ).toBeGreaterThanOrEqual(PISOS.texto);
          }
        }
      });
    }
  }
});
