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
// `success` do claro e `error` do escuro NÃO têm hex que feche o piso sem
// pagar outro contrato, e o motivo de cada um está medido abaixo. O conserto
// deles é de PAPEL: onde a cor cheia deles era tinta de texto, a tinta passou a
// ser a variante `-fg`, e a cor cheia ficou com preenchimento e ícone (piso
// 3:1, que ela cumpre).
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
    // `#5a8a5f` mede 3,62 na elevada. Varri 16.740 hexes (matiz 120°–180°, croma
    // de 0,6× a 1,8×, L 0,40–0,58): 5.463 fecham o piso E mantêm
    // `reconciliarSemanticas` intacta, mas TODOS vivem de `h` 126° para baixo com
    // croma 1,2× ou mais — um verde-oliva, outra cor, não um degrau deste verde.
    // Escurecer na mesma matiz gira o sucesso na instalação (ΔE ao accent cai
    // abaixo de 0,05 sob dicromacia), ou seja, apagaria a cor da marca.
    expect(
      contrasteNoTema("success", "surface-elevated", "claro"),
      `success no claro sobre a elevada: ${comVirgula(contrasteNoTema("success", "surface-elevated", "claro"))}:1. ` +
        "Se chegou ao piso, veja se a reconciliação ainda segura a separação do accent antes de mover para a lista",
    ).toBeLessThan(PISOS.texto);
  });

  it("dívida declarada: `error` do escuro não fecha, e o motivo é o mesmo contrato", () => {
    // `#c87263` mede 5,26 no `bg`, 4,91 na `surface` e 4,37 na elevada. Clarear
    // até o piso é possível para a Sage sozinha (4,59 em L 0,656), mas muda a
    // contagem congelada de movimentos da reconciliação nas 16 sementes de
    // `branding-contraste.test.ts` (23 → 24) — outra semântica passaria a girar
    // na instalação de alguém. Um degrau mais claro (L 0,664) já deixa `error`
    // sem rotação nenhuma. Então aqui a tinta de erro no escuro é `error-fg`.
    expect(
      contrasteNoTema("error", "surface-elevated", "escuro"),
      `error no escuro sobre a elevada: ${comVirgula(contrasteNoTema("error", "surface-elevated", "escuro"))}:1. ` +
        "Se chegou ao piso sem mexer em `branding-contraste.test.ts`, mova `error` para a lista do escuro",
    ).toBeLessThan(PISOS.texto);
  });

  it("a tinta `-fg` dos dois casos passa, e a cor cheia cabe como ícone", () => {
    // O caminho que o produto usa depois do conserto de papel.
    const casos = [
      { tema: "claro", cheia: "success", tinta: "success-fg" },
      { tema: "escuro", cheia: "error", tinta: "error-fg" },
    ] as const;
    for (const { tema, cheia, tinta } of casos) {
      for (const fundo of SUPERFICIES) {
        expect(contrasteNoTema(tinta, fundo, tema), `${tinta} sobre ${fundo}`).toBeGreaterThanOrEqual(PISOS.texto);
        // Ícone e preenchimento continuam com a cor cheia: piso de componente.
        expect(contrasteNoTema(cheia, fundo, tema), `ícone ${cheia} sobre ${fundo}`).toBeGreaterThanOrEqual(
          PISOS.componente,
        );
      }
    }
  });

  it("não sobrou cor cheia de `success` nem de `error` em texto — só em ícone", () => {
    // `text-success` em `<strong>` media 4,01 na `surface` e `text-error` em
    // `<p>` media 4,37 na elevada no escuro: os dois reprovavam como texto e os
    // dois passam como ícone. O inventário abaixo é o que sobra, e é declarado
    // (não varrido) para que um `<p className="text-success">` novo reprove em
    // vez de entrar calado na conta.
    for (const estado of ["success", "error"] as const) {
      const declarado = ICONES_DE_COR_CHEIA[estado];
      expect(usosDeCorCheia(estado), `\`text-${estado}\` (cor cheia) fora dos ícones declarados`).toEqual(declarado);
      for (const arquivo of Object.keys(declarado)) {
        const fonte = fs.readFileSync(path.join(process.cwd(), arquivo), "utf8");
        expect(fonte, `${arquivo} deixou de usar \`text-${estado}\``).toMatch(new RegExp(`text-${estado}(?![\\w-])`));
        // O que faz dele ícone, e não texto: nenhum elemento de texto com a classe.
        expect(fonte, `${arquivo} pinta texto com \`text-${estado}\``).not.toMatch(
          new RegExp(`<(p|span|strong|h[1-6]|label|li|td)[^>]*text-${estado}(?![\\w-])`),
        );
      }
    }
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

/**
 * Usos de `text-<estado>` na cor CHEIA (sem `-fg`) por arquivo, em `app/` e
 * `components/`. Conta ocorrências, não arquivos: dois glifos no mesmo arquivo
 * são dois usos, e um uso que apareceu onde não devia não pode se esconder
 * atrás de outro no mesmo arquivo.
 */
function usosDeCorCheia(estado: "success" | "warning" | "error" | "info"): Record<string, number> {
  const padrao = new RegExp(`(?<![\\w-])text-${estado}(?![\\w-])`, "g");
  const usos: Record<string, number> = {};
  const varrer = (dir: string): void => {
    for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entrada.name === "node_modules" || entrada.name.startsWith(".")) continue;
      const caminho = path.join(dir, entrada.name);
      if (entrada.isDirectory()) {
        varrer(caminho);
        continue;
      }
      if (!/\.tsx?$/.test(entrada.name) || /\.(test|spec)\./.test(entrada.name)) continue;
      const achados = fs.readFileSync(caminho, "utf8").match(padrao)?.length ?? 0;
      if (achados > 0) usos[path.relative(process.cwd(), caminho).replaceAll(path.sep, "/")] = achados;
    }
  };
  for (const raiz of ["app", "components"]) varrer(path.join(process.cwd(), raiz));
  return usos;
}

/**
 * O que sobra da cor cheia onde ela não fecha como texto: glifos, nenhum texto.
 * Declarado (e não varrido) para que um `text-success` novo em `<p>` reprove em
 * vez de entrar calado na conta. Contagem por arquivo, porque dois glifos no
 * mesmo arquivo são dois usos.
 */
const ICONES_DE_COR_CHEIA: Record<"success" | "error", Record<string, number>> = {
  success: {
    "app/app/webhooks/_components/ActivityTab.tsx": 1,
    "components/agenda/PainelDeMarcacao.tsx": 1,
  },
  error: {
    // Botão de lixeira: a cor cheia só aparece no `hover` do glifo.
    "app/app/cold-call/_client.tsx": 1,
    "app/app/webhooks/_components/ActivityTab.tsx": 1,
    "app/app/ai/followups/enrollments/[id]/_components/DossieDoFollowup.tsx": 1,
    "app/app/ai/followups/_components/QueueTab.tsx": 1,
    "components/agenda/estados.tsx": 1,
    "components/extensions/ExtensionCatalog.tsx": 1,
  },
};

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
