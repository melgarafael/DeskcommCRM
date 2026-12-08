import fs from "node:fs";
import path from "node:path";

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

// ── A sobra do #5847: `border-strong` não delimita controle ──────────────────
//
// O #5850 separou os dois papéis: `--color-border-control` (3:1) é a borda de
// CONTROLE, e `--color-border-strong` ficou em 1,59:1 no claro e 1,69:1 no
// escuro. Só que ele continuou delimitando campo, seletor e botão nas telas que
// não passam pelo `components/ui` — e um contorno de 1,59:1 some no fundo para
// quem tem vista cansada (WCAG 1.4.11 pede 3:1 para componente).
//
// A regra daqui para a frente não é uma lista de telas: é uma varredura do
// código. Em REPOUSO (`border`/`ring`, sem prefixo de estado), `border-strong`
// só pode aparecer onde NÃO delimita controle, e cada uso desses é DECLARADO
// abaixo com o motivo. Prefixo de estado (`hover:`, `focus:`) fica de fora: ali
// o token não delimita o controle, ele reage a um estado, e o piso disso é
// outra fatia.
type Uso = { arquivo: string; linha: number; estado: string; trecho: string };

const RAIZES = ["app", "components"] as const;

/** O utilitário de borda (`border`, `border-t`…, `ring`) com o token, e o prefixo de estado, se houver. */
const USO_DE_BORDA = /(?<![\w-])((?:[a-z-]+:)+)?(?:border(?:-[trblxyse])?|ring)-border-strong(?![\w-])/g;

function varrer(dir: string, saida: Uso[]): void {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === "node_modules" || entrada.name.startsWith(".")) continue;
    const caminho = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      varrer(caminho, saida);
      continue;
    }
    if (!/\.tsx?$/.test(entrada.name) || /\.(test|spec)\./.test(entrada.name)) continue;
    const arquivo = path.relative(process.cwd(), caminho).replaceAll(path.sep, "/");
    fs.readFileSync(caminho, "utf8")
      .split("\n")
      .forEach((linha, indice) => {
        for (const achado of linha.matchAll(USO_DE_BORDA)) {
          saida.push({
            arquivo,
            linha: indice + 1,
            estado: (achado[1] ?? "").trim(),
            trecho: linha.trim(),
          });
        }
      });
  }
}

const USOS: Uso[] = [];
for (const raiz of RAIZES) varrer(path.join(process.cwd(), raiz), USOS);
const EM_REPOUSO = USOS.filter((uso) => uso.estado === "");

/**
 * Os usos em repouso que NÃO delimitam controle, com o motivo de cada tela.
 * `usos` é a contagem por arquivo: uso novo aqui tem de ser declarado (e um uso
 * que sumiu tem de sair da lista), senão a cerca vira inventário morto.
 */
const DECORATIVOS: readonly { arquivo: string; usos: number; motivo: string }[] = [
  {
    arquivo: "app/app/activities/_components/ActivityReportClient.tsx",
    usos: 1,
    motivo: "marcador tracejado do compromisso na linha do tempo: forma, não alvo de clique",
  },
  {
    arquivo: "app/app/cadencias/[id]/_components/CanvasDoFluxo.tsx",
    usos: 1,
    motivo: "círculo do ícone do passo no canvas: desenho do fluxo, não controle",
  },
  {
    arquivo: "components/kanban/OwnerBadge.tsx",
    usos: 1,
    motivo: "anel tracejado do avatar sem dono: espaço reservado, não controle",
  },
  {
    arquivo: "components/agenda/QuemConduz.tsx",
    usos: 1,
    motivo: "pílula ESTÁTICA de quem conduz (o botão ao lado é controle e usa `border-control`)",
  },
  {
    arquivo: "components/contacts/TimelineView.tsx",
    usos: 1,
    motivo: "o mesmo marcador tracejado da linha do tempo, na ficha do contato",
  },
  {
    arquivo: "components/inbox/CRMSidePanel.tsx",
    usos: 1,
    motivo: "selo tracejado que marca a atividade no painel do inbox, sem interação",
  },
];

const RAZAO_DECORATIVA = {
  claro: contrasteNoTema("border-strong", "surface", "claro"),
  escuro: contrasteNoTema("border-strong", "surface", "escuro"),
} as const;

function comVirgula(razao: number): string {
  return razao.toFixed(2).replace(".", ",");
}

describe("a borda forte não delimita controle (#5847)", () => {
  it("todo uso em repouso de `border-strong` é decorativo e está declarado", () => {
    const declarados = new Map(DECORATIVOS.map((item) => [item.arquivo, item]));
    const contagem = new Map<string, number>();
    const problemas: string[] = [];

    for (const uso of EM_REPOUSO) {
      contagem.set(uso.arquivo, (contagem.get(uso.arquivo) ?? 0) + 1);
      if (!declarados.has(uso.arquivo)) {
        problemas.push(`${uso.arquivo}:${uso.linha} — ${uso.trecho}`);
      }
    }
    for (const item of DECORATIVOS) {
      const encontrados = contagem.get(item.arquivo) ?? 0;
      if (encontrados !== item.usos) {
        problemas.push(`${item.arquivo} — ${encontrados} uso(s) em repouso, ${item.usos} declarado(s)`);
      }
    }

    expect(
      problemas,
      "borda de CONTROLE delimitada por `--color-border-strong`, que mede " +
        `${comVirgula(RAZAO_DECORATIVA.claro)}:1 no claro e ${comVirgula(RAZAO_DECORATIVA.escuro)}:1 no escuro ` +
        `(piso de componente: ${PISOS.componente}:1). Use \`border-border-control\`; ` +
        "se o uso não delimita controle, declare-o em DECORATIVOS com o motivo.",
    ).toEqual([]);
  });

  it("`border-strong` continua existindo e em uso no que não é controle", () => {
    // Presença do token nos dois temas: `contrasteNoTema` lança se ele sumir do
    // `globals.css` ou da ponte do `@theme inline`.
    for (const tema of TEMAS) {
      expect(contrasteNoTema("border-strong", "surface", tema), `border-strong no tema ${tema}`).toBeGreaterThan(0);
    }
    // E uso real: apagar a última borda decorativa também apaga a razão de o
    // token existir — a lista acima fica sem sentido e o token vira lixo.
    expect(EM_REPOUSO.length, "usos decorativos de border-strong").toBe(
      DECORATIVOS.reduce((soma, item) => soma + item.usos, 0),
    );
    expect(EM_REPOUSO.length).toBeGreaterThan(0);
  });

  it("a borda decorativa fica abaixo do piso, e é por isso que ela não delimita controle", () => {
    for (const tema of TEMAS) {
      const razao = contrasteNoTema("border-strong", "surface", tema);
      expect(
        razao,
        `border-strong no tema ${tema}: ${comVirgula(razao)}:1. Se ele passar a cumprir ` +
          `o piso de componente, a separação do #5850 perde a razão de ser — revise esta cerca`,
      ).toBeLessThan(PISOS.componente);
    }
  });
});
