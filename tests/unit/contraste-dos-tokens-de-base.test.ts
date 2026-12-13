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

    // O botão ativo "Nota interna" do Composer é `bg-warning text-bg`: rótulo na
    // cor do fundo da página em cima do preenchimento âmbar. Antes era
    // `text-warning-fg`, tinta escura da MESMA família, e media 1,62:1 no claro.
    it(`${tema}: o rótulo sobre o preenchimento de aviso (\`text-bg\`) passa de ${PISOS.texto}:1`, () => {
      expect(contrasteNoTema("bg", "warning", tema)).toBeGreaterThanOrEqual(PISOS.texto);
    });
  }

  it("nenhum preenchimento cheio de estado leva a tinta `-fg` da própria família", () => {
    // `-fg` é tinta para a superfície neutra ou o `-bg` claro; sobre a cor cheia
    // as duas são vizinhas de luminosidade e o texto some (1,14:1 no claro).
    const achados = ["app", "components"].flatMap((raiz) =>
      arquivosComCasamento(path.join(process.cwd(), raiz), /\bbg-(success|warning|error|info) text-\1-fg\b/),
    );
    expect(achados, "arquivos com `bg-<estado> text-<estado>-fg`").toEqual([]);
  });
});

// ── A cor CHEIA de estado também vira tinta de texto ────────────────────────
//
// `--color-warning` não é só preenchimento de selo: o produto escreve
// `<p className="text-xs text-warning">` em 19 lugares, sem o sufixo `-fg` que
// existe desde o #5850 (e que só cobre quem o adotou). Nesses pontos a tinta é
// a cor cheia, e era ali que `warning` media 3,34:1 contra a superfície elevada
// — a mesma `#b07a2b` do selo, ilegível como texto pequeno.
//
// O conserto é no token, não em cada `<p>`: a cor desce um degrau de
// luminosidade dentro da MESMA matiz e do MESMO croma (h 72,6° → 72°,
// C 0,114), o que também melhora o rótulo branco sobre o preenchimento
// (3,71 → 5,24).
//
// `success` e `error` ficam de fora por MEDIÇÃO, e a dívida está declarada
// abaixo com o número na mão: escurecer o verde da Sage o aproxima do accent
// verde o bastante para a reconciliação de semânticas girar a cor, e clarear o
// vermelho do escuro reordena os movimentos que `branding-contraste.test.ts`
// congela. Nenhum dos dois tem hex que feche o piso sem mexer no outro
// contrato — o caminho deles é a variante `-fg`, provada pela lista `TEXTO`.
const CORES_DE_ESTADO: Record<Tema, readonly string[]> = {
  claro: ["warning"],
  escuro: ["success", "warning", "info"],
};

describe("a cor cheia de estado serve de texto e cabe no piso", () => {
  for (const tema of TEMAS) {
    for (const token of CORES_DE_ESTADO[tema]) {
      it(`${tema}: \`${token}\` como texto passa de ${PISOS.texto}:1 em toda superfície`, () => {
        for (const fundo of SUPERFICIES) {
          expect(contrasteNoTema(token, fundo, tema), `${token} sobre ${fundo}`).toBeGreaterThanOrEqual(
            PISOS.texto,
          );
        }
      });
    }
  }

  it("dívida declarada: `success` do claro não fecha, e o motivo é o accent", () => {
    // `#5a8a5f` mede 3,62 na elevada. A varredura de matiz 100°–175° com croma
    // de 0,7× a 1,8× NÃO achou um único hex que alcance 4,5:1 sem mudar o
    // resultado de `reconciliarSemanticas` — o verde de sucesso e o accent Sage
    // (#506d48) são a mesma família, e o piso de separação sob dicromacia
    // (0,05) é o que impede os dois de virarem o mesmo pixel. Escurecer a cor
    // faria a régua GIRAR o sucesso na instalação, ou seja, apagaria a cor.
    const elevada = contrasteNoTema("success", "surface-elevated", "claro");
    expect(
      elevada,
      `success no claro sobre a elevada: ${comVirgula(elevada)}:1. Se chegou ao piso, ` +
        "veja se a reconciliação ainda segura a separação do accent antes de mover para a lista",
    ).toBeLessThan(PISOS.texto);
    // E o caminho que o produto usa, esse passa com folga.
    expect(contrasteNoTema("success-fg", "surface-elevated", "claro")).toBeGreaterThanOrEqual(PISOS.texto);
  });

  it("dívida declarada: `error` do escuro não fecha na superfície elevada", () => {
    // `#c87263` mede 5,26 sobre o `bg` e 4,91 sobre a `surface`, mas 4,37 sobre a
    // elevada. Clarear até o piso move a cor o bastante para aparecer um
    // `semantica_deslocada|escuro|error` a mais nas métricas congeladas de
    // `branding-contraste.test.ts`. São dois contratos, e este PR não reescreve
    // o outro: no escuro a tinta de erro é `error-fg`, que passa nas três.
    const elevada = contrasteNoTema("error", "surface-elevated", "escuro");
    expect(
      elevada,
      `error no escuro sobre a elevada: ${comVirgula(elevada)}:1. Se chegou ao piso, ` +
        "confira a reconciliação e mova `error` para a lista do escuro",
    ).toBeLessThan(PISOS.texto);
    expect(contrasteNoTema("error-fg", "surface-elevated", "escuro")).toBeGreaterThanOrEqual(PISOS.texto);
  });

  it("ainda há uso real da cor cheia como texto (senão esta cerca mede o nada)", () => {
    // Se um dia todo `text-warning` virar `text-warning-fg`, o piso da cor cheia
    // deixa de ser uma questão de leitura e passa a ser só de preenchimento:
    // aí este bloco sai inteiro, junto com a razão de o hex ter descido.
    const arquivos = ["app", "components"].flatMap((raiz) =>
      arquivosComCasamento(path.join(process.cwd(), raiz), TEXTO_COM_COR_CHEIA),
    );
    expect(arquivos.length, "arquivos que pintam texto com a cor cheia de estado").toBeGreaterThan(0);
  });
});

/** `text-<estado>` sem o sufixo `-fg` (o `-fg` quebra o casamento). */
const TEXTO_COM_COR_CHEIA = /(?:^|[\s"'])(?:[a-z-]+:)*text-(?:success|warning|error|info)(?![\w-])/;

/** Arquivos de `dir` (sem testes) cujo conteúdo casa com `padrao`. */
function arquivosComCasamento(dir: string, padrao: RegExp): string[] {
  const achados: string[] = [];
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === "node_modules" || entrada.name.startsWith(".")) continue;
    const caminho = path.join(dir, entrada.name);
    if (entrada.isDirectory()) achados.push(...arquivosComCasamento(caminho, padrao));
    else if (/\.tsx?$/.test(entrada.name) && !/\.(test|spec)\./.test(entrada.name)) {
      const texto = fs.readFileSync(caminho, "utf8");
      if (padrao.test(texto)) {
        achados.push(path.relative(process.cwd(), caminho).replaceAll(path.sep, "/"));
      }
    }
  }
  return achados;
}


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
