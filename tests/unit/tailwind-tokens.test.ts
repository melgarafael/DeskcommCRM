import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CHAVES_DE_TOKEN_DO_TEMA } from "@/lib/extensions/tema";

/**
 * Guardas da migração para o Tailwind 4 (config em CSS).
 *
 * O `tailwind.config.ts` deixou de existir: o que era `theme.extend` virou um
 * bloco `@theme inline` dentro de `app/globals.css`. Isso troca um arquivo que
 * o TypeScript conferia por um arquivo que ninguém confere — e três coisas
 * passam a poder quebrar em silêncio, com build verde e tela errada. Cada uma
 * tem um teste aqui.
 */

const RAIZ = process.cwd();
const CSS = fs.readFileSync(path.join(RAIZ, "app/globals.css"), "utf8");

/** Recorta `<seletor> { … }` por casamento de chave, ancorado em início de linha. */
function bloco(seletor: string): string {
  const rx = new RegExp(`^${seletor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "m");
  const i = CSS.search(rx);
  if (i < 0) throw new Error(`não achei o bloco \`${seletor}\` em globals.css`);
  const fim = CSS.indexOf("\n}", i);
  if (fim < 0) throw new Error(`bloco \`${seletor}\` sem fechamento em globals.css`);
  return CSS.slice(i, fim);
}

/** Nomes de custom property declarados dentro de um bloco. */
function propsDe(texto: string): string[] {
  return [...texto.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].flatMap((m) => (m[1] ? [m[1]] : []));
}

describe("Tailwind 4 — a ponte token → utilitário", () => {
  it("não voltou a existir config em JS nem diretiva `@tailwind`", () => {
    // Os dois convivem tecnicamente (`@config` existe no v4), mas conviver é o
    // problema: com um `tailwind.config.ts` de volta, metade dos tokens passa a
    // vir de um arquivo e metade do outro, e a divergência só aparece na tela.
    expect(fs.existsSync(path.join(RAIZ, "tailwind.config.ts"))).toBe(false);
    expect(fs.existsSync(path.join(RAIZ, "tailwind.config.js"))).toBe(false);
    expect(CSS).not.toMatch(/^@tailwind\s/m);
    expect(CSS).toMatch(/^@import "tailwindcss"/m);
  });

  it("mantém os blocos de token FORA de `@layer` — é o que neutraliza a auto-referência", () => {
    // `@theme inline` emite, dentro de `@layer theme`, linhas do tipo
    // `--color-bg: var(--color-bg)`, porque os nomes de token do produto já
    // ocupam o namespace `--color-*` do Tailwind. Elas são inofensivas por UM
    // motivo só: declaração sem layer vence declaração em layer, e o `:root`
    // autoral está sem layer. Embrulhar `:root` num `@layer` inverteria a
    // precedência, a auto-referência passaria a valer, e TODA cor do produto
    // viraria inválida — tela em branco e preto, com build verde.
    // O que se procura é o bloco que DECLARA token. `@layer base` legitimamente
    // tem um `[data-theme="dark"] { color-scheme: dark }` — regra de tema, não
    // definição de token; ela pode morar em layer sem consequência nenhuma.
    for (const l of CSS.matchAll(/^@layer\s+([a-z]+)\s*\{/gim)) {
      const inicio = l.index ?? 0;
      const fim = CSS.indexOf("\n}", inicio);
      const corpo = CSS.slice(inicio, fim < 0 ? CSS.length : fim);
      const regras = corpo.matchAll(/^\s*(:root|\[data-theme="(?:light|dark)"\])\s*\{/gm);
      for (const r of regras) {
        const de = r.index ?? 0;
        const ate = corpo.indexOf("}", de);
        const dentro = corpo.slice(de, ate < 0 ? corpo.length : ate);
        expect(
          /^\s*--[a-z0-9-]+\s*:/im.test(dentro),
          `\`${r[1]}\` declara token dentro de @layer ${l[1]} — isso liga a auto-referência`,
        ).toBe(false);
      }
    }
  });

  it("todo token que o `@theme inline` consome existe no `:root`", () => {
    // Um `var(--color-foo)` no @theme apontando para nada não gera erro: o
    // utilitário nasce, aplica um valor vazio, e o elemento fica sem cor. Este
    // teste é o que transforma o erro de digitação em falha de CI.
    const raiz = new Set(propsDe(bloco(":root")));
    const tema = bloco("@theme inline");
    const consumidos = [...tema.matchAll(/var\((--[a-z0-9-]+)\)/gi)].flatMap((m) =>
      m[1] ? [m[1]] : [],
    );

    expect(consumidos.length).toBeGreaterThan(50);

    // As duas fontes são injetadas pelo `next/font` como custom property no
    // `<html>` (app/layout.tsx), não pelo `:root` do CSS — por isso não caem na
    // regra acima. A isenção não é um buraco: o teste confere logo abaixo que
    // elas continuam sendo declaradas lá.
    const DE_FORA_DO_CSS = ["--font-atkinson", "--font-mono"];
    const layout = fs.readFileSync(path.join(RAIZ, "app/layout.tsx"), "utf8");
    for (const v of DE_FORA_DO_CSS) {
      expect(layout, `${v} deixou de ser declarada pelo next/font`).toContain(`"${v}"`);
    }

    const orfaos = [...new Set(consumidos)].filter(
      (v) => !raiz.has(v) && !DE_FORA_DO_CSS.includes(v),
    );
    expect(orfaos, `tokens referenciados no @theme mas ausentes do :root`).toEqual([]);
  });

  it("nenhum componente usa, como utilitário, token do `:root` que o `@theme` não faz ponte", () => {
    // A MÃO INVERSA do teste acima, e o defeito que ela pega é pior, porque é
    // invisível: o teste anterior olha do `@theme` para o `:root` e pega o token
    // que não existe; este olha do COMPONENTE para o `@theme` e pega a classe
    // que não existe.
    //
    // A armadilha é o nome. Quem lê `--color-accent-fg` no `:root` conclui que
    // `text-accent-fg` é o utilitário — mas o Tailwind gera utilitário a partir
    // das CHAVES do `@theme inline`, e lá a chave é `--color-accent-foreground`.
    // O resultado de `text-accent-fg` não é erro: é NADA. A classe não é
    // emitida, o elemento não recebe `color`, e o texto herda a cor da página.
    //
    // Medido no CSS que o dev server servia quando esta guarda nasceu:
    // `bg-accent` aparecia 24 vezes e `text-accent-fg`, ZERO. Os dois vinham na
    // mesma `className` — então o fundo pintava com o accent da marca e a letra
    // ficava na cor do texto da página. Numa instalação com marca escura
    // (`#062b46`, medida em cliente real) isso é escuro sobre escuro: a aba
    // ativa da agenda ficou ilegível em 6 arquivos, com build, lint e a suíte
    // inteira verdes.
    //
    // Por que a guarda é esta e não "proibir `-fg`": porque o produto tem
    // `--color-success-fg` e irmãs, que TÊM ponte e são utilitários legítimos.
    // O que define o defeito não é o sufixo, é a ausência de ponte — então a
    // guarda deriva a lista de proibidos do próprio CSS, e não de uma lista
    // digitada aqui, que envelheceria na primeira ponte nova.
    const doTema = new Set(propsDe(bloco("@theme inline")));
    const semPonte = [...new Set(propsDe(bloco(":root")))]
      .filter((p) => p.startsWith("--color-") && !doTema.has(p))
      .map((p) => p.replace("--color-", ""));

    // Se um dia TODO token do `:root` ganhar ponte, esta guarda fica sem alvo e
    // passa por vacuidade. Isso é sucesso, não buraco — mas registre-se que o
    // conjunto medido no nascimento era exatamente um: `accent-fg`.
    const culpados = semPonte.flatMap((nome) =>
      ocorrencias(
        listarFontes(["app", "components", "lib", "hooks"]),
        // Os prefixos são os que consomem `--color-*`. A variante (`hover:`,
        // `dark:`, `data-[…]:`) entra pelo lookbehind, igual às guardas de
        // `rounded`/`shadow` — sem ela, `hover:text-accent-fg` passaria verde
        // enquanto pinta errado sob o cursor, que é o modo mais difícil de ver.
        new RegExp(
          `(?<=[\\s"'\`:])(?:text|bg|border|ring|outline|fill|stroke|from|via|to|divide|accent|caret|shadow)-${nome}(?=[\\s"'\`/!]|$)`,
          "g",
        ),
      ).map((onde) => `${onde}  (${nome})`),
    );

    expect(
      culpados,
      "classe montada com nome de token que o `@theme inline` não faz ponte — ela não gera CSS nenhum",
    ).toEqual([]);
  });

  it("o scanner não lê arquivo de teste", () => {
    // Teste mora ao lado do componente, dentro das pastas do `@source`. Um
    // exemplo de classe com `env(...)` num comentário de teste virou regra, e o
    // `next dev` respondia 500 em toda tela; o `next build` passava, e por isso
    // nenhum gate viu.
    expect(CSS).toMatch(/^@source not "\.\.\/\*\*\/\*\.test\.\{ts,tsx\}";/m);
  });

  it("o `@source` cobre toda pasta que realmente escreve className", () => {
    // `source(none)` desliga a descoberta automática. O preço é este: pasta de
    // UI nova fora da lista perde TODAS as classes, sem erro de build — a tela
    // simplesmente renderiza sem estilo.
    const declarados = [...CSS.matchAll(/^@source\s+"\.\.\/([a-z-]+)"/gim)].flatMap((m) =>
      m[1] ? [m[1]] : [],
    );
    expect(declarados.length).toBeGreaterThan(0);

    const raizesComClasse = fs
      .readdirSync(RAIZ, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
      .map((d) => d.name)
      .filter((nome) => {
        // Só interessa pasta que entrega UI ao browser. `tests/` e `docs/`
        // escrevem className em fixture e em exemplo, e ficam de fora de
        // propósito — varrê-las publicaria CSS que nenhuma tela usa.
        if (["tests", "docs", "scripts", "supabase", "public", "tasks", "loop"].includes(nome)) {
          return false;
        }
        return temClassName(path.join(RAIZ, nome));
      });

    const faltando = raizesComClasse.filter((n) => !declarados.includes(n));
    expect(faltando, "pasta com className fora do @source de app/globals.css").toEqual([]);
  });
});

/**
 * Toda classe de cor precisa de um token que a gere — a lição da #5184.
 *
 * A família `danger` — em classe de texto, de fundo e de borda — estava em 11
 * arquivos e NÃO pintava nada: o Tailwind 4 gera utilitário a partir das
 * CHAVES do `@theme inline`, e não existe `--color-danger` em lugar nenhum do
 * `app/globals.css` (o token da mesma cor se chama `--color-destructive`). Nem
 * erro, nem aviso: o texto herdava a cor da página, o fundo ficava
 * transparente.
 *
 * A guarda acima (`…sem ponte`) não pega este caso, e a razão é estrutural: ela
 * deriva os nomes proibidos dos tokens do `:root` que não ganharam ponte. Um
 * nome que não existe em LUGAR NENHUM — nem no `:root`, nem no `@theme` — não
 * está em nenhum dos dois lados, então escapa. Lista manual também não resolve:
 * na primeira vez que alguém inventar `text-alerta`, ela envelhece.
 *
 * Por isso esta guarda é a mão que faltava: para cada utilitário de cor que o
 * código escreve, exige uma FAMÍLIA que exista. Família = primeiro segmento de
 * um token publicado no `@theme inline` (`accent-500` → `accent`) ou de um
 * token da paleta PADRÃO do Tailwind, lida do `theme.css` do pacote. Nome
 * inventado não fala com família nenhuma e reprova sozinho.
 *
 * O que fica fora, dito para ninguém supor que está coberto: um erro de
 * digitação DENTRO de família conhecida (`text-accent-strng`) passa — a família
 * existe. Medido na árvore desta issue, esse furo tem dois moradores antigos e
 * alheios ao recorte (`text-accent-strong`, `border-warning-border`), registrados
 * no PR e NÃO tocados aqui.
 */
describe("Tailwind 4 — toda classe de cor precisa de família de token (issue #5184)", () => {
  /** Tokens que o `@theme inline` publica — é deles que o Tailwind gera utilitário. */
  const PUBLICADOS = new Set(
    propsDe(bloco("@theme inline"))
      .filter((p) => p.startsWith("--color-"))
      .map((p) => p.slice("--color-".length)),
  );

  /**
   * Famílias válidas. Nenhuma digitada aqui: saem do `@theme inline` do produto
   * e do `theme.css` do próprio pacote (a paleta padrão continua valendo —
   * `text-red-500` pinta porque existe no Tailwind, não porque existe no
   * produto). `current`, `transparent` e `inherit` são palavras do CSS, aceitas
   * sem token declarado.
   */
  const FAMILIAS = new Set<string>(["current", "transparent", "inherit"]);
  for (const token of PUBLICADOS) FAMILIAS.add(token.split("-")[0]!);
  const PALETA_PADRAO = fs.readFileSync(
    path.join(RAIZ, "node_modules/tailwindcss/theme.css"),
    "utf8",
  );
  for (const d of PALETA_PADRAO.matchAll(/^\s*--color-([a-z][a-z0-9-]*)\s*:/gim)) {
    FAMILIAS.add(d[1]!.split("-")[0]!);
  }

  it("nenhuma classe de cor cita família inexistente", () => {
    const achados = ocorrenciasDeClasse(
      listarFontes(["app", "components", "lib", "hooks"]),
      // A variante (`hover:`, `dark:`, `md:`, `data-[…]:`) entra pelo separador
      // `:` do prefixo; o `/` e o `!` do lookahead são o alpha e o `important`.
      /(?:^|[\s"'`:])(text|bg|border|ring|fill|stroke)-([a-z][a-z0-9-]*)(?=[\s"'`/!]|$)/g,
    );

    // Piso de vacuidade: a árvore escreve centenas destas classes. Se a
    // varredura zerar (extrator quebrado, `node_modules` fora do lugar), o
    // verde seria cego — e cego é indistinguível de guarda morta.
    expect(achados.length, "guarda cega: nenhuma classe de cor varrida").toBeGreaterThan(200);

    const mudas = [
      ...new Set(
        achados
          .filter(({ nome }) => {
            if (SINTAXE_NAO_COR.some((rx) => rx.test(nome))) return false;
            // `ring-offset-<cor>` fala do token do offset, não de uma família
            // chamada `offset`.
            const segmentos = nome.replace(/^offset-/, "").split("-");
            return !segmentos.some((s) => FAMILIAS.has(s));
          })
          .map(({ onde, prefixo, nome }) => `${onde}  ${prefixo}-${nome}`),
      ),
    ].sort();

    expect(
      mudas,
      "classe de cor sem token que a gere não emite CSS: o texto herda a cor da página e o fundo fica transparente, com build verde",
    ).toEqual([]);
  });
});

describe("Tailwind 4 — utilitários que mudaram de significado", () => {
  const ARQUIVOS = listarFontes(["app", "components", "lib", "hooks"]);

  it("não usa `rounded` puro — no v4 ele é 0.25rem, não o `--radius-md` do produto", () => {
    // No v3 este projeto redefinia o DEFAULT de borderRadius para
    // `var(--radius-md)` (8px). O v4 não tem esse DEFAULT sobrescrevível — nem
    // por `@utility rounded`, que o embutido vence. Deixar `rounded` puro
    // encolhe o raio de 8px para 4px em silêncio.
    //
    // O `:` dentro do lookbehind é CARGA, não enfeite — quem "simplificar"
    // essa classe de caractere reabre um buraco que este PR já pagou uma vez.
    // Sem ele a guarda só enxerga `rounded` precedido de espaço ou aspas, e
    // passa VERDE por `hover:rounded`, `md:rounded` e
    // `data-[state=active]:rounded`, que encolhem o raio exatamente igual — só
    // que sob condição, que é pior, porque nem na tela salta.
    //
    // A história é o argumento, e ela está no `git log` deste arquivo. As
    // guardas de `outline-none` e `flex-*` têm o `:` desde o PRIMEIRO commit
    // da migração (72d2ed4c): quem as escreveu já conhecia a variante. A linha
    // do `rounded` — a troca principal do PR, 60 linhas varridas contra o
    // merge-base 165e8f0f — nasceu sem ele. Depois o
    // `data-[state=active]:shadow` de `components/ui/tabs.tsx` escapou por
    // essa ausência exata e ganhou o commit 966d8f93, cujo assunto diz
    // literalmente "a sombra da aba ativa tinha o mesmo defeito do `rounded`";
    // a guarda nova nasceu COM o `:` e a do `rounded` continuou sem. Ou seja:
    // consertou-se a instância e não a classe, e esta linha era a instância
    // que sobrou. Para reprovar de novo, se alguém duvidar: plante
    // `hover:rounded` num `className` de `components/` e rode este arquivo.
    const culpados = ocorrencias(ARQUIVOS, /(?<=[\s"'`:])rounded(?=[\s"'`!]|$)/g);
    expect(culpados, "use `rounded-md` (8px) ou o grau explícito").toEqual([]);
  });

  it("não usa `outline-none` — no v4 esse nome virou `outline-hidden`", () => {
    // O `outline-none` do v4 é outra coisa (`outline-style: none`) e não
    // preserva o contorno transparente que o modo de alto contraste do sistema
    // precisa. Trocar por engano degrada acessibilidade sem quebrar nada.
    const culpados = ocorrencias(ARQUIVOS, /(?<=[\s"'`:])outline-none(?=[\s"'`!]|$)/g);
    expect(culpados, "use `outline-hidden`").toEqual([]);
  });

  it("não usa `shadow` puro — o v4 embute um preto fixo, cego ao tema escuro", () => {
    // Irmão exato do caso `rounded` acima, e a razão de ele existir: o v3
    // redefinia DOIS defaults contra token do produto —
    // `borderRadius.DEFAULT: var(--radius-md)` e `boxShadow.DEFAULT:
    // var(--shadow-sm)`. A migração varreu o primeiro e passou reto pelo
    // segundo, porque `shadow` não tem hífen e não casa nenhuma varredura de
    // `shadow-*`.
    //
    // Medido com o `@tailwindcss/cli` 4.3.3 contra este mesmo globals.css:
    //   .shadow    → 0 1px 3px 0 rgb(0 0 0 / 0.1), …   ← literal, FIXO
    //   .shadow-sm → var(--shadow-sm)                  ← o token, que muda no escuro
    // O `--shadow-sm` do produto é rgba(20,18,14,…) no claro e rgba(0,0,0,.40)
    // no escuro. `shadow` puro perde a diferença sem erro nenhum: build verde,
    // aba ativa com sombra errada em 11 telas.
    //
    // Não dá para consertar pelo `@theme`: o `.shadow` do v4 é embutido com
    // valor literal e o embutido vence — igual ao `rounded`.
    const culpados = ocorrencias(ARQUIVOS, /(?<=[\s"'`:])shadow(?=[\s"'`!]|$)/g);
    expect(culpados, "use `shadow-sm` (o `--shadow-sm` do produto) ou o grau explícito").toEqual([]);
  });

  it("não usa `flex-shrink-*` / `flex-grow-*` — renomeados para `shrink-*` / `grow-*`", () => {
    const culpados = ocorrencias(ARQUIVOS, /(?<=[\s"'`:])flex-(shrink|grow)(-\d+)?(?=[\s"'`!]|$)/g);
    expect(culpados, "use `shrink-*` / `grow-*`").toEqual([]);
  });
});

describe("Tailwind 4 — `space-*` põe a margem no filho ANTERIOR", () => {
  it("o rótulo declara display de bloco — senão a margem do grupo evapora", () => {
    // O v3 gerava `.space-y-N > :not([hidden]) ~ :not([hidden]) { margin-top }`
    // — margem no filho SEGUINTE. O v4 gera
    // `:where(.space-y-N > :not(:last-child)) { margin-block-end }` — margem no
    // filho ANTERIOR. Num grupo `<Label>` + campo, o anterior é o rótulo; e
    // `<label>` nasce `display: inline`, que IGNORA margem vertical.
    //
    // Resultado medido na migração: todo grupo de formulário perdia exatamente
    // um `--space-N`, colando rótulo e campo. Não gera erro, não muda teste, e
    // some no meio de 91 arquivos alterados.
    const fonte = fs.readFileSync(path.join(RAIZ, "components/ui/label.tsx"), "utf8");
    const classes = /cva\(\s*\n?\s*"([^"]+)"/.exec(fonte)?.[1] ?? "";
    expect(classes, "não achei a string de classe do labelVariants").not.toBe("");
    expect(
      /\b(block|inline-block|flex|inline-flex|grid|inline-grid|table)\b/.test(classes),
      `labelVariants voltou a ser inline: "${classes}"`,
    ).toBe(true);
  });

  it("nenhum `<label>` cru dentro de container espaçado fica sem display", () => {
    // A mesma armadilha do `Label`, na forma solta. Um `<label>` escrito à mão
    // como primeiro filho de um `space-y-*` perde o respiro do grupo — e o
    // componente consertado não o alcança. Achados 10 assim na migração
    // (audit, CapturasTab, onboarding/funil).
    //
    // A heurística é a janela de 3 linhas acima: em JSX o container espaçado
    // abre logo antes do rótulo. Ela erra para menos (rótulo longe do
    // container abridor passa), nunca para mais — e o complemento é a sonda
    // `tests/sonda-tailwind-4-antes-depois.ts`, que mede na TELA quem é inline
    // de verdade. Estática acha barato, sonda acha certo.
    const DISPLAY = /\b(block|inline-block|flex|inline-flex|grid|inline-grid|table)\b/;
    const suspeitos: string[] = [];
    for (const f of listarFontes(["app", "components"])) {
      if (!f.endsWith(".tsx")) continue;
      const linhas = fs.readFileSync(f, "utf8").split("\n");
      linhas.forEach((linha, i) => {
        const m = /<label[^>]*className="([^"]*)"/.exec(linha);
        if (!m || DISPLAY.test(m[1] ?? "")) return;
        const contexto = linhas.slice(Math.max(0, i - 3), i).join("\n");
        if (/space-[xy]-[0-9.]+/.test(contexto)) {
          suspeitos.push(`${path.relative(RAIZ, f)}:${i + 1}`);
        }
      });
    }
    expect(suspeitos, "adicione `block` — senão a margem do grupo evapora").toEqual([]);
  });

  it("nenhum componente de rótulo do design system fica sem display", () => {
    // Generaliza o de cima: qualquer `<label` cru que este projeto renderize
    // dentro de um grupo espaçado tem o mesmo problema. Aqui a guarda é sobre
    // os componentes de UI, que são os reusados; rótulo solto em tela é achado
    // de sonda (`tests/sonda-tailwind-4-antes-depois.ts`), não de unidade.
    const dir = path.join(RAIZ, "components/ui");
    const suspeitos: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of src.matchAll(/<label\s+className="([^"]*)"/g)) {
        const c = m[1] ?? "";
        if (!/\b(block|inline-block|flex|inline-flex|grid|table)\b/.test(c)) {
          suspeitos.push(`components/ui/${f}: <label className="${c.slice(0, 50)}">`);
        }
      }
    }
    expect(suspeitos, "rótulo inline dentro de componente de UI").toEqual([]);
  });
});

// ── auxiliares ────────────────────────────────────────────────────────────

function listarFontes(raizes: string[]): string[] {
  const saida: string[] = [];
  const anda = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (d.name === "node_modules" || d.name.startsWith(".")) continue;
        anda(p);
      } else if (/\.tsx?$/.test(d.name) && !/\.(test|spec)\.tsx?$/.test(d.name)) {
        saida.push(p);
      }
    }
  };
  for (const r of raizes) {
    const p = path.join(RAIZ, r);
    if (fs.existsSync(p)) anda(p);
  }
  return saida;
}

// ⚠️ O LOOKAHEAD `(?=[\s"\'`!]|$)` DAS QUATRO REGEXES, e por que ele tem `!` e `$`.
//
// Esta é a TERCEIRA vez que o mesmo defeito aparece neste arquivo, e as duas
// primeiras foram consertadas por INSTÂNCIA — que é justamente o que deixou a
// terceira nascer:
//
//   1ª  `data-[state=active]:shadow` escapou porque o LOOKBEHIND não tinha `:`.
//       Conserto: pôr `:` na regex do `shadow`.
//   2ª  `hover:rounded` escapou pelo MESMO motivo, na regex do `rounded`, que
//       tinha ficado de fora do conserto anterior.
//       Conserto: pôr `:` na regex do `rounded`.
//   3ª  `rounded!` e `rounded` no FIM DA LINHA escapavam pelo LOOKAHEAD, que era
//       `(?=[\s"\'`])` nas quatro — cego para o sufixo `!` (a forma `important`
//       do Tailwind 4) e para o fim de linha, que acontece em toda classe que
//       cai no fim de um template literal multi-linha.
//
// O conserto da 3ª foi aplicado nas QUATRO ao mesmo tempo, de propósito. As duas
// primeiras vezes trataram o sítio que doía e deixaram os irmãos com o mesmo
// buraco; a lição é que o furo é da FORMA da regex, não da classe que ela caça.
//
// Provado por plantio, com a previsão escrita antes: com o lookahead velho, dos
// três violadores (`rounded!`, `rounded` no fim de linha, `rounded ` com espaço)
// a guarda pegava UM. Com o novo, pega os três — e `rounded-md`, `rounded-lg`,
// `rounded-full!` continuam passando, que é o controle que impede uma regex de
// "acertar" reprovando tudo.
//
// O que este lookahead NÃO cobre, escrito para ninguém supor que cobre: classe
// colada em outra sem separador (`roundedpx-2` não é classe válida, então não
// importa), e classe montada por concatenação em tempo de execução
// (`"round" + "ed"`), que nenhuma varredura de texto pega.
function ocorrencias(arquivos: string[], rx: RegExp): string[] {
  const achados: string[] = [];
  for (const f of arquivos) {
    const linhas = fs.readFileSync(f, "utf8").split("\n");
    linhas.forEach((linha, i) => {
      // Prosa não é classe. `lib/ai/cost.ts` documenta "rounded up" e viraria
      // culpado; a heurística de linha de comentário é grosseira mas suficiente,
      // porque nenhuma classe do produto mora em linha iniciada por `*` ou `//`.
      const cru = linha.trimStart();
      if (cru.startsWith("*") || cru.startsWith("//") || cru.startsWith("/*")) return;
      if (new RegExp(rx.source, rx.flags.replace("g", "")).test(linha)) {
        achados.push(`${path.relative(RAIZ, f)}:${i + 1}`);
      }
    });
  }
  return achados;
}

/**
 * O que NÃO é cor: os cinco prefixos têm sufixos que não nomeiam token nenhum —
 * lado de borda, largura de anel, tamanho de texto, alinhamento, direção de
 * gradiente. Esta lista é de SINTAXE do Tailwind; nome de COR não entra aqui, e
 * é por isso que um nome inventado (`danger`) não tem onde se esconder.
 */
const SINTAXE_NAO_COR: RegExp[] = [
  /^\d+(\.\d+)?$/, // escala numérica: border-2, ring-4, stroke-1.5
  /^[tblrxyse](-\d+(\.\d+)?)?$/, // lado/aresta: border-b, border-x-2, ring-y
  /^offset-\d+(\.\d+)?$/, // ring-offset-2
  /^(2xs|xs|sm|base|lg|xl|[2-9]xl)$/, // corpo de texto
  /^(left|center|right|justify|start|end)$/, // alinhamento
  /^(wrap|nowrap|balance|pretty|ellipsis|clip)$/, // quebra e transbordo
  /^(uppercase|lowercase|capitalize|underline|overline|line-through|no-underline)$/,
  /^underline-offset-\d+$/,
  /^(none|solid|dashed|dotted|double|hidden|collapse|separate|inset)$/, // estilo de borda/anél
  /^(gradient|linear|radial|conic)(-|$)/, // forma e direção de gradiente
  /^(top|bottom|left|right|center)(-|$)/, // posição de background
  /^(auto|cover|contain|repeat|no-repeat|repeat-x|repeat-y|fixed|local|scroll)$/,
  /^(clip|origin|blend)-(|.*)$/, // background-clip/origin/blend
  /^(round|butt|square)$/, // linecap do stroke
  /^(shadow|spacing)(-|$)/, // text-shadow-*, border-spacing-*
];

/**
 * Literais de string que de fato carregam classe: `className=…`, chaves que
 * terminam em `…Class…` (`borderClassName:`) e as chamadas de
 * `cn`/`cva`/`clsx`/`twMerge`.
 *
 * Varrer o arquivo cru traria a allowlist de propriedades CSS de
 * `lib/branding/css-personalizado.ts` (`"border-color"`, `"border-radius"`,
 * `"text-transform"`) como se fossem utilitários — e guarda que acusa prosa é
 * guarda que a próxima pessoa desliga.
 */
function literaisDeClasse(fonte: string): { texto: string; indice: number }[] {
  const saida: { texto: string; indice: number }[] = [];
  const MARCAS = /\b(?:className\s*=|[\w$]*Class[\w$]*\s*[:=]|(?:cn|cva|clsx|twMerge)\s*\()/g;

  /** Anda uma string literal e devolve o índice logo depois da aspa de fecho. */
  const pulaString = (i: number): number => {
    const aspa = fonte[i]!;
    let j = i + 1;
    while (j < fonte.length) {
      const c = fonte[j]!;
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === aspa) return j + 1;
      j++;
    }
    return j;
  };

  /** Do abre em `i`, devolve o índice logo depois do fecha correspondente. */
  const pulaExpressao = (i: number): number => {
    let profundidade = 0;
    for (let j = i; j < fonte.length; j++) {
      const c = fonte[j]!;
      if (c === '"' || c === "'" || c === "`") {
        j = pulaString(j) - 1;
        continue;
      }
      if (c === "(" || c === "{" || c === "[") profundidade++;
      else if (c === ")" || c === "}" || c === "]") {
        profundidade--;
        if (profundidade === 0) return j + 1;
      }
    }
    return fonte.length;
  };

  for (const m of fonte.matchAll(MARCAS)) {
    let i = (m.index ?? 0) + m[0].length;
    while (i < fonte.length && /\s/.test(fonte[i]!)) i++;
    const c = fonte[i];
    if (!c) break;
    const fim =
      c === '"' || c === "'" || c === "`"
        ? pulaString(i)
        : c === "{" || c === "("
          ? pulaExpressao(i)
          : i;
    if (fim <= i) continue;
    // Dentro da expressão, todo literal é candidato — inclusive o que mora na
    // interpolação de um template (`${ativo ? "…" : ""}`).
    for (const lit of fonte
      .slice(i, fim)
      .matchAll(/"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\]*)`/g)) {
      saida.push({
        texto: lit[1] ?? lit[2] ?? lit[3] ?? "",
        indice: i + (lit.index ?? 0),
      });
    }
  }
  return saida;
}

/** Utilitários que casam `rx` nos literais de classe, com arquivo:linha. */
function ocorrenciasDeClasse(
  arquivos: string[],
  rx: RegExp,
): { onde: string; prefixo: string; nome: string }[] {
  const achados: { onde: string; prefixo: string; nome: string }[] = [];
  for (const f of arquivos) {
    const fonte = fs.readFileSync(f, "utf8");
    for (const { texto, indice } of literaisDeClasse(fonte)) {
      const linha = fonte.slice(0, indice).split("\n").length;
      for (const m of texto.matchAll(rx)) {
        achados.push({
          onde: `${path.relative(RAIZ, f)}:${linha}`,
          prefixo: m[1]!,
          nome: m[2]!,
        });
      }
    }
  }
  return achados;
}

function temClassName(dir: string): boolean {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === "node_modules" || d.name.startsWith(".")) continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (temClassName(p)) return true;
    } else if (/\.tsx$/.test(d.name) && fs.readFileSync(p, "utf8").includes("className=")) {
      return true;
    }
  }
  return false;
}

/**
 * O `/60` que nunca pintou — e que a migração fez pintar.
 *
 * No v3 este projeto mapeava os tokens de cor para `var(--color-…)`, um valor
 * de cor COMPLETO. O modificador de alpha do v3 só sabia injetar opacidade em
 * canais (`rgb(var(--x) / <alpha-value>)`); diante de um `var()` inteiro ele
 * não tinha onde encaixar o número e **descartava o `/NN` em silêncio**. Ou
 * seja: `text-muted-foreground/60` renderizava cor cheia, e a transparência que
 * o autor escreveu nunca existiu na tela.
 *
 * O v4 resolve alpha por `color-mix()`, que funciona com qualquer valor. Medido
 * neste mesmo globals.css:
 *   .text-muted-foreground\/60 → color-mix(in oklab,
 *                                  var(--color-text-muted) 60%, transparent)
 * A transparência passa a valer de verdade — e aí o que era decoração morta
 * vira contraste real. No tema claro o rótulo de grupo do menu caía de 6.98:1
 * para 2.77:1, abaixo do mínimo AA de 4.5:1, e reprovava o `expectNoBlockingA11y`
 * de `tests/e2e/rbac-roles.spec.ts` com violação `color-contrast` (serious).
 *
 * Esta guarda não tem lista de nomes proibidos: ela LÊ a paleta do globals.css,
 * resolve o token nos DOIS temas e calcula o contraste. Um alpha que passe
 * folgado continua permitido; um que derrube o texto abaixo de 4.5:1 reprova
 * sozinho, sem ninguém precisar lembrar de atualizar lista nenhuma. É a
 * diferença entre prender a instância e prender a classe — e ela se paga: a
 * varredura à mão que precedeu esta guarda cobriu quatro famílias de token e
 * passou reto por `text-warning/80`, que a versão calculada achou de graça.
 *
 * Duas decisões de MEDIDA, ambas para não gerar falso vermelho (guarda que
 * mente é guarda que a próxima pessoa desliga):
 *
 *  1. `<x>-foreground` é medido contra `--color-<x>`, não contra o fundo da
 *     página. `text-primary-foreground` é o texto DENTRO do balão `bg-primary`;
 *     medi-lo sobre `--color-surface` dá 1.00:1 — número sem sentido, porque
 *     essa combinação não existe na tela.
 *  2. Linha com `aria-hidden` é pulada. São ícones decorativos, que o próprio
 *     axe não submete à regra `color-contrast` por não serem texto.
 */
describe("Tailwind 4 — alpha em cor de texto agora PINTA, então precisa passar no contraste", () => {
  const MINIMO_AA = 4.5;
  /** Fundos de página, por nome de token (sem o prefixo `--color-`). */
  const FUNDOS_DE_PAGINA = ["surface", "bg", "surface-elevated"];

  /** `#rgb`/`#rrggbb` → canais. Devolve null para o que não sabemos medir. */
  function canais(v: string): [number, number, number] | null {
    const s = v.trim();
    const m6 = /^#([0-9a-f]{6})$/i.exec(s);
    if (m6?.[1]) {
      const h = m6[1];
      return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
    }
    const m3 = /^#([0-9a-f]{3})$/i.exec(s);
    if (m3?.[1]) {
      const h = m3[1];
      return [0, 1, 2].map((i) => parseInt(h[i]! + h[i]!, 16)) as [number, number, number];
    }
    return null;
  }

  /** Declarações `--x: valor` de um bloco, como mapa. */
  function mapaDe(texto: string): Map<string, string> {
    const m = new Map<string, string>();
    for (const d of texto.matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/gim)) {
      if (d[1] && d[2] && !m.has(d[1])) m.set(d[1], d[2].trim());
    }
    return m;
  }

  const TEMA = {
    claro: mapaDe(bloco(":root")),
    escuro: mapaDe(bloco('[data-theme="dark"]')),
  };
  const PONTE = mapaDe(bloco("@theme inline"));

  /**
   * Resolve o token até um hex, seguindo `var(--color-y)` pela ponte do
   * `@theme` e pela paleta do tema. Devolve null quando não chega a um hex — e
   * quem chama TRATA o null como "não sei medir", nunca como "passou".
   */
  function corDoToken(nome: string, tema: "claro" | "escuro"): [number, number, number] | null {
    let atual = `--color-${nome}`;
    for (let i = 0; i < 8; i++) {
      const bruto = TEMA[tema].get(atual) ?? PONTE.get(atual);
      if (!bruto) return null;
      const direto = canais(bruto);
      if (direto) return direto;
      const via = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(bruto);
      if (!via?.[1]) return null;
      if (via[1] === atual) {
        // `--x: var(--x)` é a ponte do `@theme inline` apontando para a
        // primitiva de mesmo nome; a paleta do tema é quem tem o valor.
        const prim = TEMA[tema].get(atual);
        return prim ? canais(prim) : null;
      }
      atual = via[1];
    }
    return null;
  }

  function luminancia([r, g, b]: [number, number, number]): number {
    const c = [r, g, b].map((v) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  function contraste(fg: [number, number, number], bg: [number, number, number]): number {
    const [a, b] = [luminancia(fg), luminancia(bg)].sort((x, y) => y - x) as [number, number];
    return (a + 0.05) / (b + 0.05);
  }

  function sobre(
    fg: [number, number, number],
    bg: [number, number, number],
    alpha: number,
  ): [number, number, number] {
    return fg.map((f, i) => Math.round(f * alpha + bg[i]! * (1 - alpha))) as [
      number,
      number,
      number,
    ];
  }

  /** Os fundos contra os quais ESTE token é medido — ver decisão (1) acima. */
  function fundosDe(token: string): string[] {
    const par = /^(.+)-foreground$/.exec(token)?.[1];
    if (!par) return FUNDOS_DE_PAGINA;
    // `muted-foreground` e irmãos neutros resolvem para um fundo de página; aí
    // medir contra os três é mais fiel do que contra o par nominal, porque é
    // assim que eles aparecem na tela (texto secundário sobre card, bg, etc.).
    const corDoPar = corDoToken(par, "claro");
    const ehFundoDePagina = FUNDOS_DE_PAGINA.some((f) => {
      const c = corDoToken(f, "claro");
      return c && corDoPar && c.join() === corDoPar.join();
    });
    return ehFundoDePagina || !corDoPar ? FUNDOS_DE_PAGINA : [par];
  }

  it("nenhum `text-<token>/<alpha>` cai abaixo de 4.5:1 em nenhum dos dois temas", () => {
    const ARQUIVOS = listarFontes(["app", "components", "lib", "hooks"]);
    const rx = /(?<=[\s"'`:])text-([a-z][a-z0-9-]*)\/(\d{1,3})(?=[\s"'`!]|$)/g;

    const reprovados: string[] = [];
    const naoMedidos: string[] = [];
    let medidos = 0;

    for (const f of ARQUIVOS) {
      const linhas = fs.readFileSync(f, "utf8").split("\n");
      linhas.forEach((linha, i) => {
        const cru = linha.trimStart();
        if (cru.startsWith("*") || cru.startsWith("//") || cru.startsWith("/*")) return;
        if (linha.includes("aria-hidden")) return; // ver decisão (2) acima
        for (const m of linha.matchAll(rx)) {
          const token = m[1]!;
          const alpha = Number(m[2]) / 100;
          const onde = `${path.relative(RAIZ, f)}:${i + 1}  text-${token}/${m[2]}`;
          for (const tema of ["claro", "escuro"] as const) {
            const cor = corDoToken(token, tema);
            if (!cor) {
              // Sonda cega que devolve verde é indistinguível de guarda morta:
              // registra em vez de silenciar.
              naoMedidos.push(`${onde} [${tema}]`);
              continue;
            }
            for (const nomeFundo of fundosDe(token)) {
              const bg = corDoToken(nomeFundo, tema);
              if (!bg) {
                naoMedidos.push(`${onde} [${tema}] fundo ${nomeFundo}`);
                continue;
              }
              medidos++;
              const r = contraste(sobre(cor, bg, alpha), bg);
              if (r < MINIMO_AA) {
                reprovados.push(
                  `${onde} → ${r.toFixed(2)}:1 sobre --color-${nomeFundo} (${tema}); ` +
                    `sem o /${m[2]} seria ${contraste(cor, bg).toFixed(2)}:1`,
                );
              }
            }
          }
        }
      });
    }

    // Controle positivo: a árvore comprovadamente TEM alphas de cor de texto.
    // Se a contagem de medições zerar, a guarda cegou (regex, paleta renomeada,
    // `bloco()` mudando de forma) e o verde seria falso.
    expect(medidos, `guarda cega: nenhum alpha medido. Não-medidos: ${naoMedidos.join(", ")}`)
      .toBeGreaterThan(0);

    expect(
      [...new Set(reprovados)].sort(),
      "o alpha PINTA no v4: ou tire o `/NN` (restaura o que a produção já mostra) ou use um alpha que passe",
    ).toEqual([]);
  });
});

/**
 * A família `surface-*` — classe que nomeia token INEXISTENTE é classe MUDA.
 *
 * Medido na `main` a9a99abc86, quando o funil da issue #3791 ganhou esta guarda:
 * `app/globals.css` declara, de superfície, exatamente DOIS tokens —
 * `--color-surface` (#ffffff/#1d1c17) e `--color-surface-elevated`
 * (#f5f3ee/#272620) — e o `@theme inline` faz ponte para esses dois e só para
 * esses dois. A árvore usava TRÊS nomes: 89 chamadas de `bg-surface-elevated`
 * (pintavam), 6 de `bg-surface-muted` (o quadro do funil: coluna da etapa,
 * cabeçalho preso, esqueleto do quadro, aviso de funil arquivado e o hover de
 * "Ignorar"/"Encerrar" da próxima ação e da reativação) e 2 de
 * `bg-surface-sunken` (dois painéis da agenda). As oito NÃO pintavam: o
 * Tailwind 4 gera utilitário a partir das CHAVES do `@theme inline`, então
 * `bg-surface-muted` não é erro nem aviso — é ausência de regra. Coluna
 * transparente sobre o fundo da página, e hover que não acende no cursor.
 *
 * ── Por que o token NÃO foi criado, e sim trocado ───────────────────────────
 *
 * Porque `lib/extensions/tema.ts` ENUMERA os tokens que uma extensão pode
 * sobrescrever (`CHAVES_DE_TOKEN_DO_TEMA`, allowlist fechada — o `z.object`
 * dela é `.strict()`), e as cinco paletas de `app/design/lib/tokens.ts`
 * declaram superfície como registro FECHADO por tema (`bg`, `surface`,
 * `surfaceElevated`, `text`, `textMuted`, `border`) nos dois modos. Criar
 * `--color-surface-muted` exigiria: uma chave na allowlist do tema de extensão,
 * um campo em CADA uma das 5 paletas × 2 temas, a ponte no `@theme inline` e a
 * linha no espelho `[data-theme="light"]`. Faltando qualquer uma, a instalação
 * que escolheu um tema de extensão fica sem o token e a coluna volta a não
 * pintar — só que agora num cliente, não no CI. `--color-surface-elevated` já é
 * a superfície suave, já está em todas as paletas e já tem par nos dois temas,
 * então é ela que o quadro passa a usar.
 *
 * ── Por que a guarda olha a FAMÍLIA, e não os dois nomes ────────────────────
 *
 * Porque o furo não é `muted` nem `sunken`: é usar `bg-surface-<qualquer>` sem
 * conferir se `<qualquer>` existe. Prender os dois nomes de hoje deixaria o
 * terceiro nascer igual — e nesta mesma árvore esse padrão já custou três
 * rodadas (ver o comentário do lookahead acima). O conjunto proibido é derivado
 * do próprio CSS: o nome tem de estar no `:root` E no `@theme inline`. Nenhuma
 * lista digitada aqui envelhece.
 */
describe("Tailwind 4 — `bg-surface-*` sem token é classe muda", () => {
  const PONTE = new Set(propsDe(bloco("@theme inline")));
  const DECLARADOS = new Set(propsDe(bloco(":root")));
  const FONTES_DE_UI = listarFontes(["app", "components", "lib", "hooks"]);

  /**
   * `bg-surface-<nome>` escrito em className, com arquivo:linha.
   *
   * A regex é a MESMA forma das guardas de `rounded`/`shadow`: o lookbehind com
   * `:` pega `hover:bg-surface-…` e `data-[…]:bg-surface-…` (o hover morto da
   * issue é exatamente essa forma), e o lookahead com `/` e `!` pega o
   * modificador de alpha (`bg-surface-elevated/40`, que é o da coluna) e o
   * `important` do v4.
   */
  function superficies(arquivos: string[]): { onde: string; nome: string }[] {
    const achados: { onde: string; nome: string }[] = [];
    const rx = /(?<=[\s"'`:])bg-(surface-[a-z0-9-]+)(?=[\s"'`/!]|$)/g;
    for (const f of arquivos) {
      const linhas = fs.readFileSync(f, "utf8").split("\n");
      linhas.forEach((linha, i) => {
        const cru = linha.trimStart();
        if (cru.startsWith("*") || cru.startsWith("//") || cru.startsWith("/*")) return;
        for (const m of linha.matchAll(rx)) {
          achados.push({ onde: `${path.relative(RAIZ, f)}:${i + 1}`, nome: m[1]! });
        }
      });
    }
    return achados;
  }

  const resolve = (nome: string) =>
    DECLARADOS.has(`--color-${nome}`) && PONTE.has(`--color-${nome}`);

  it("nenhuma classe `bg-surface-*` nomeia token que o CSS não declara e o `@theme` não faz ponte", () => {
    const achadas = superficies(FONTES_DE_UI);

    // Piso de vacuidade: a família é usada de verdade na árvore (97 chamadas
    // medidas em 31/10/2026). Guarda que varre zero arquivo — `@source`
    // mudando, `listarFontes` quebrado — passa verde sem provar nada.
    expect(achadas.length).toBeGreaterThan(50);

    const mudas = achadas
      .filter(({ nome }) => !resolve(nome))
      .map(({ onde, nome }) => `${onde}  bg-${nome}`);
    expect(
      mudas,
      "`bg-surface-*` sem `--color-surface-*` no `:root` + ponte no `@theme inline` não gera regra nenhuma: o elemento fica transparente, com build verde",
    ).toEqual([]);
  });

  it("as seis superfícies do quadro do funil resolvem (issue #3791)", () => {
    // Os seis usos medidos na `main` a9a99abc86, arquivo por arquivo — a lista
    // é o escopo da issue, e falhar aqui é falhar no defeito que o autor viu.
    const SITES = [
      "app/app/pipelines/[id]/_client.tsx", // aviso de funil arquivado
      "components/kanban/NextActionSlot.tsx", // hover de "Ignorar"
      "components/kanban/ReactivationSlot.tsx", // hover de "Encerrar"
      "components/kanban/KanbanBoard.tsx", // esqueleto do quadro
      "components/kanban/StageColumn.tsx", // coluna (2: corpo e cabeçalho)
    ];
    const achadas = superficies(SITES.map((p) => path.join(RAIZ, p)));

    // `StageColumn.tsx` contribui com dois; o piso é 6, e não igualdade, para
    // que uma coluna nova legítima não reprove por ser a sétima.
    expect(
      achadas.length,
      `esperava ao menos 6 usos de bg-surface-* no quadro do funil, achei ${achadas.length}`,
    ).toBeGreaterThanOrEqual(6);

    expect(
      achadas.filter(({ nome }) => !resolve(nome)).map(({ onde, nome }) => `${onde}  bg-${nome}`),
      "superfície do quadro sem fundo: nenhuma destas classes pinta hoje",
    ).toEqual([]);
  });

  it("`surface-elevated` resolve para cor nos dois temas e se distingue da página e do card", () => {
    /** Declarações `--x: valor` de um bloco, como mapa. */
    const declaracoes = (seletor: string) => {
      const mapa = new Map<string, string>();
      for (const d of bloco(seletor).matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/gim)) {
        if (d[1] && d[2]) mapa.set(d[1], d[2].trim());
      }
      return mapa;
    };

    // Os três blocos que o produto realmente aplica: o `:root` (claro), o
    // atributo escuro, e o espelho de subárvore clara — este último existe para
    // que um `<div data-theme="light">` dentro de página escura receba token.
    const BLOCOS = {
      ":root": declaracoes(":root"),
      '[data-theme="dark"]': declaracoes('[data-theme="dark"]'),
      '[data-theme="light"]': declaracoes('[data-theme="light"]'),
    } as const;

    for (const [nome, mapa] of Object.entries(BLOCOS)) {
      const elevada = mapa.get("--color-surface-elevated");
      expect(elevada, `--color-surface-elevated ausente em ${nome}`).toMatch(/^#[0-9a-f]{6}$/i);

      // "Resolver para cor" não basta: um token que devolvesse o MESMO valor do
      // fundo da página ou do card seria invisível — o defeito da issue com
      // outro nome. A asserção é a diferença, medida nos dois valores reais.
      for (const vizinho of ["--color-surface", "--color-bg"]) {
        expect(mapa.get(vizinho), `${vizinho} ausente em ${nome}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(
          elevada,
          `em ${nome} a superfície elevada repete ${vizinho}: a coluna e o hover continuariam invisíveis`,
        ).not.toBe(mapa.get(vizinho));
      }
    }

    // E a ponte: sem ela a classe existe no código e não no CSS.
    expect(PONTE.has("--color-surface-elevated")).toBe(true);

    // O token escolhido está na allowlist do tema de extensão. É a MEDIDA que
    // decidiu entre criar `surface-muted` e reusar `surface-elevated`: um nome
    // fora desta lista não é sobrescrevível por paleta de extensão.
    expect(CHAVES_DE_TOKEN_DO_TEMA as readonly string[]).toContain("--color-surface-elevated");
  });
});
