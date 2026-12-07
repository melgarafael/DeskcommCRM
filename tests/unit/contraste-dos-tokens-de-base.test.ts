import { describe, expect, it } from "vitest";

import { PISOS } from "@/lib/branding/contraste";
import { contrasteNoTema, type Tema } from "../setup/contraste-do-utilitario";

/**
 * Piso de contraste dos tokens NEUTROS de texto e de borda, nos dois temas (#5847).
 *
 * A régua de `lib/branding/contraste.ts` mede o que deriva do acento. O texto
 * sutil e a borda de campo ficavam fora dela, e foi por ali
 * que o piso caiu: a data da conversa na lista chegou a 2,33:1 no tema escuro.
 * Aqui cada par é medido do próprio `globals.css`, contra as três superfícies.
 */
const SUPERFICIES = ["bg", "surface", "surface-elevated"] as const;
const TEMAS: Tema[] = ["claro", "escuro"];

// Texto de ESTADO usa a variante `-fg`: a cor cheia (`success`, `warning`…) é
// de preenchimento e participa da reconciliação com o acento, não é mexida aqui.
const TEXTO = ["text", "text-muted", "text-subtle", "success-fg", "warning-fg", "error-fg", "info-fg"] as const;

describe("tokens de base cabem no piso de contraste", () => {
  for (const tema of TEMAS) {
    for (const token of TEXTO) {
      it(`${tema}: \`${token}\` como texto passa de ${PISOS.texto}:1 em toda superfície`, () => {
        for (const fundo of SUPERFICIES) {
          expect(contrasteNoTema(token, fundo, tema), `${token} sobre ${fundo}`).toBeGreaterThanOrEqual(PISOS.texto);
        }
      });
    }

    it(`${tema}: a borda de campo (\`border-control\`, \`input\`) passa de ${PISOS.componente}:1`, () => {
      for (const token of ["border-control", "input"]) {
        for (const fundo of SUPERFICIES) {
          expect(contrasteNoTema(token, fundo, tema), `${token} sobre ${fundo}`).toBeGreaterThanOrEqual(PISOS.componente);
        }
      }
    });

    it(`${tema}: o rótulo do botão destrutivo passa de ${PISOS.texto}:1 sobre o erro`, () => {
      expect(contrasteNoTema("destructive-foreground", "error", tema)).toBeGreaterThanOrEqual(PISOS.texto);
    });
  }
});
