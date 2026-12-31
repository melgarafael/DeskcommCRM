/**
 * A LEITURA do relatório de defasagem entre a documentação original e a
 * tradução — módulo PURO: sem I/O, sem `process.exit`, sem import de terceiro.
 *
 * ## Por que isto existe, e por que NÃO é um selo
 *
 * `scripts/selar-traducao.selo.ts` decidiu, com razão medida, que os READMEs
 * ficam fora do selo: são o arquivo mais editado do repositório e selá-los
 * transformaria cada conserto num PR bloqueado até duas re-traduções. O
 * desfecho realista de um gate assim não seria "traduções em dia" — seria
 * alguém rodar `--todas` sem traduzir, e o selo morre parecendo proteção.
 *
 * A decisão está certa e deixa um buraco: sem selo e sem nada no lugar, a
 * tradução atrasada só aparece quando alguém repara. Este relatório ocupa esse
 * lugar com a única forma que não desenha o próprio mecanismo de derrota —
 * **mede e avisa, sem impedir merge**. O código de saída é 0 sempre; `--falhar`
 * existe para o dia em que o dono decidir que a dívida está paga e quiser o
 * gate, e é opt-in justamente para essa decisão ser dele, não do script.
 *
 * ## Por que a régua compara FORMA, e não texto
 *
 * Título de seção é traduzido (`## Atualizar` × `## Updating`): comparar texto
 * daria 100% de divergência num par em dia, e um relatório que grita sempre é
 * um relatório que ninguém lê. O que sobrevive à tradução é
 *
 *   1. a FORMA — quantas seções de cada nível existem; e
 *   2. o que os blocos de código FAZEM — a que seção pertencem e quantos são.
 *
 * Medido nos READMEs de hoje: comparar linha a linha o interior das cercas
 * acusa 13 falsos positivos (`SEU_IP` × `YOUR_IP`, comentário traduzido na
 * mesma linha do comando, `pnpm typecheck # …` com a glosa traduzida). Contar
 * blocos por seção acusa exatamente 1, que é dívida de verdade. A régua vale
 * pelo que ela NÃO acusa.
 *
 * ## O limite, declarado
 *
 * Renomear um título sem mexer na contagem não aparece aqui — é indistinguível
 * de traduzir o título, que é o caso normal. Trocar a ORDEM de duas seções do
 * mesmo nível também passa. O relatório não finge cobrir isso: ele cobre seção
 * que sumiu, seção que sobrou e bloco de código que ficou para trás, que é onde
 * a defasagem cobra preço (o leitor da tradução segue um passo que não existe
 * mais, ou não encontra o comando que o original manda rodar).
 */

/** Um documento markdown já lido do disco. */
export type Documento = {
  /** Caminho relativo à raiz — é o que aparece no relatório. */
  readonly nome: string;
  readonly conteudo: string;
};

/** Um cabeçalho fora de cerca. `linha` é 1-based, como no editor. */
export type Secao = {
  readonly nivel: number;
  readonly titulo: string;
  readonly linha: number;
  /** Índice do H2 que a contém; `-1` antes do primeiro H2. */
  readonly indiceDoH2: number;
};

/** Um bloco cercado. `comandos` são as linhas que NÃO são comentário. */
export type Bloco = {
  readonly linha: number;
  readonly linguagem: string;
  readonly indiceDoH2: number;
  readonly comandos: readonly string[];
};

/** Uma dívida apontada, já no formato que o relatório imprime. */
export type Achado = {
  readonly tipo: "secao" | "bloco";
  /** De quem é a falta: da tradução (o original tem mais) ou do original. */
  readonly lado: "traducao" | "original";
  readonly quantidade: number;
  readonly secaoDoOriginal: string;
  /** Vazio quando a seção não tem par nenhum do outro lado. */
  readonly secaoDaTraducao: string;
  readonly detalhe: string;
};

export type Relatorio = {
  readonly original: string;
  readonly traducao: string;
  readonly linhas: { readonly original: number; readonly traducao: number };
  readonly secoes: { readonly original: number; readonly traducao: number };
  readonly porNivel: Readonly<
    Record<number, { readonly original: number; readonly traducao: number }>
  >;
  readonly blocos: { readonly original: number; readonly traducao: number };
  /** `false` quando a estrutura divergiu e o bloco deixou de ser comparável. */
  readonly blocosComparados: boolean;
  readonly emDia: boolean;
  readonly achados: readonly Achado[];
};

const CABECALHO = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const CERCA = /^\s*(```|~~~)(.*)$/;

/**
 * Os cabeçalhos do documento, na ordem, ignorando o que está DENTRO de cerca.
 *
 * O `#` de um comentário de shell (`# das 2h às 5h59`) já foi lido como título
 * por uma varredura ingênua neste repositório; num README cheio de `bash`, isso
 * inventa seções que não existem e o relatório passa a medir ruído.
 */
export function secoesDe(markdown: string): Secao[] {
  const secoes: Secao[] = [];
  let emCerca = false;
  let indiceDoH2 = -1;

  for (const [i, linha] of markdown.split("\n").entries()) {
    if (CERCA.test(linha)) {
      emCerca = !emCerca;
      continue;
    }
    if (emCerca) continue;

    const m = CABECALHO.exec(linha);
    if (!m?.[1] || !m[2]) continue;

    const nivel = m[1].length;
    if (nivel <= 2) indiceDoH2 += 1;
    secoes.push({ nivel, titulo: m[2].trim(), linha: i + 1, indiceDoH2 });
  }

  return secoes;
}

/**
 * Os blocos cercados do documento, com o índice do H2 que os contém.
 *
 * `comandos` descarta linha vazia e linha que começa com `#`: comentário é
 * traduzido, comando não. É o que permite nomear o bloco que ficou para trás
 * (`SYSTEM_UPDATE_WINDOW=…`) sem acusar bloco traduzido como dívida.
 */
export function blocosDe(markdown: string): Bloco[] {
  const blocos: Bloco[] = [];
  let emCerca = false;
  let linguagem = "";
  let inicio = 0;
  let buffer: string[] = [];
  let indiceDoH2 = -1;

  for (const [i, linha] of markdown.split("\n").entries()) {
    const m = CERCA.exec(linha);
    if (m) {
      if (!emCerca) {
        emCerca = true;
        linguagem = (m[2] ?? "").trim();
        inicio = i + 1;
        buffer = [];
      } else {
        emCerca = false;
        blocos.push({ linha: inicio, linguagem, indiceDoH2, comandos: comandosDe(buffer) });
      }
      continue;
    }

    if (emCerca) {
      buffer.push(linha);
      continue;
    }

    if (/^#{1,2}\s/.test(linha) && CABECALHO.test(linha)) indiceDoH2 += 1;
  }

  return blocos;
}

function comandosDe(linhas: readonly string[]): readonly string[] {
  return linhas.map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("#"));
}

function tituloDoH2(secoes: readonly Secao[], indice: number): string {
  return secoes.find((s) => s.nivel === 2 && s.indiceDoH2 === indice)?.titulo ?? "";
}

function contarPorNivel(secoes: readonly Secao[]): Record<number, number> {
  const contagem: Record<number, number> = {};
  for (const s of secoes) contagem[s.nivel] = (contagem[s.nivel] ?? 0) + 1;
  return contagem;
}

/**
 * Os blocos do lado maior que NÃO têm par no lado menor.
 *
 * Casar por posição erra: no "Atualizar" de hoje o original tem três blocos
 * (`SYSTEM_UPDATE_WINDOW`, `update.sh`, `desinstalar_docker.sh`) e a tradução
 * tem dois (os dois últimos, com o caminho traduzido). Cortar pela diferença de
 * contagem nomearia o `desinstalar_docker.sh`, que EXISTE na tradução, e
 * esconderia o `SYSTEM_UPDATE_WINDOW`, que é a dívida — um relatório que aponta
 * o bloco errado é pior que nenhum.
 *
 * O casamento é por forma (mesma quantidade de linhas de comando) e ao menos
 * UMA linha idêntica. Linha idêntica é o que sobrevive à tradução: `bash
 * hostgator-setup-kit/update.sh` casa mesmo com `cd /caminho/do/…` de um lado e
 * `cd /path/to/…` do outro. Bloco cujo conteúdo inteiro foi traduzido não casa
 * por linha nenhuma — e aí ele aparece, o que é o comportamento certo.
 */
function blocosSemPar(maiores: readonly Bloco[], menores: readonly Bloco[]): Bloco[] {
  const disponiveis = [...menores];
  const semPar: Bloco[] = [];

  for (const bloco of maiores) {
    const i = disponiveis.findIndex(
      (c) =>
        c.comandos.length === bloco.comandos.length &&
        bloco.comandos.some((linha) => c.comandos.includes(linha)),
    );
    if (i >= 0) disponiveis.splice(i, 1);
    else semPar.push(bloco);
  }

  return semPar;
}

function linhasDe(conteudo: string): number {
  return conteudo.replace(/\n$/, "").split("\n").length;
}

/**
 * Compara dois documentos e devolve as dívidas DOS DOIS LADOS.
 *
 * A comparação de seção é por CONTAGEM POR NÍVEL, e não por posição: com o
 * título traduzido, alinhar por posição transformaria "a tradução acrescentou
 * uma seção no meio" em "todas as seções seguintes divergem" — 12 achados para
 * um problema. A contagem diz o que o mantenedor precisa saber (sumiu uma
 * seção de nível 3) e nomeia a primeira que ficou sem par.
 *
 * A comparação de bloco é por SEÇÃO — o índice do H2 é a âncora que sobrevive à
 * tradução, porque seções homólogas ocupam a mesma posição no par.
 */
export function compararReadmes(original: Documento, traducao: Documento): Relatorio {
  const secoesOriginal = secoesDe(original.conteudo);
  const secoesTraducao = secoesDe(traducao.conteudo);
  const blocosOriginal = blocosDe(original.conteudo);
  const blocosTraducao = blocosDe(traducao.conteudo);
  const achados: Achado[] = [];

  const nivelOriginal = contarPorNivel(secoesOriginal);
  const nivelTraducao = contarPorNivel(secoesTraducao);
  const niveis = [...new Set([...Object.keys(nivelOriginal), ...Object.keys(nivelTraducao)])]
    .map(Number)
    .sort((a, b) => a - b);

  const porNivel: Record<number, { original: number; traducao: number }> = {};

  for (const nivel of niveis) {
    const a = nivelOriginal[nivel] ?? 0;
    const b = nivelTraducao[nivel] ?? 0;
    porNivel[nivel] = { original: a, traducao: b };
    if (a === b) continue;

    achados.push({
      tipo: "secao",
      lado: a > b ? "traducao" : "original",
      quantidade: Math.abs(a - b),
      secaoDoOriginal: "",
      secaoDaTraducao: "",
      detalhe:
        `nível ${nivel}: ${a} no original, ${b} na tradução` +
        " — a contagem não diz QUAL sumiu; confira os títulos um a um",
    });
  }

  const indices = [
    ...new Set([...blocosOriginal, ...blocosTraducao].map((b) => b.indiceDoH2)),
  ].sort((a, b) => a - b);

  /**
   * O bloco é comparado POR SEÇÃO, e a seção é ancorada no ordinal do H2 — o que
   * só vale quando os dois arquivos têm a mesma quantidade de H2. Medido no par
   * pt→es de hoje: a tradução tem um H2 a menos, todos os ordinais seguintes
   * escorregam, e o relatório passa a dizer que o bloco de "Testes" está em
   * "Documentación". Isso não é dívida, é desalinhamento — e um relatório que
   * aponta a seção errada ensina a ignorá-lo.
   *
   * Quando a estrutura já divergiu, o relatório diz isso e para aí: conserte a
   * estrutura primeiro, e os blocos voltam a ser comparáveis no próximo run.
   */
  const estruturaAlinhada = (nivelOriginal[2] ?? 0) === (nivelTraducao[2] ?? 0);

  for (const indice of estruturaAlinhada ? indices : []) {
    const noOriginal = blocosOriginal.filter((b) => b.indiceDoH2 === indice);
    const naTraducao = blocosTraducao.filter((b) => b.indiceDoH2 === indice);
    if (noOriginal.length === naTraducao.length) continue;

    const sobrandoNoOriginal = noOriginal.length > naTraducao.length;
    const sobra = sobrandoNoOriginal ? noOriginal : naTraducao;
    const falta = sobrandoNoOriginal ? naTraducao : noOriginal;
    const semPar = blocosSemPar(sobra, falta).flatMap((b) => b.comandos.slice(0, 2));

    achados.push({
      tipo: "bloco",
      lado: sobrandoNoOriginal ? "traducao" : "original",
      quantidade: Math.abs(noOriginal.length - naTraducao.length),
      secaoDoOriginal: tituloDoH2(secoesOriginal, indice) || "(antes do primeiro H2)",
      secaoDaTraducao: tituloDoH2(secoesTraducao, indice),
      detalhe:
        `${noOriginal.length} bloco(s) no original, ${naTraducao.length} na tradução` +
        (semPar.length > 0 ? `; sem par: ${semPar.join(" · ")}` : ""),
    });
  }

  return {
    original: original.nome,
    traducao: traducao.nome,
    linhas: {
      original: linhasDe(original.conteudo),
      traducao: linhasDe(traducao.conteudo),
    },
    secoes: { original: secoesOriginal.length, traducao: secoesTraducao.length },
    porNivel,
    blocos: { original: blocosOriginal.length, traducao: blocosTraducao.length },
    blocosComparados: estruturaAlinhada,
    emDia: achados.length === 0,
    achados,
  };
}

/**
 * O código de saída. **0 por padrão**, sempre — tradução atrasada não pode
 * travar entrega de código.
 *
 * `--falhar` inverte isso para o dia em que o dono quiser o gate; o teste
 * guarda as três combinações para a decisão não ser reescrita por acidente.
 */
export function codigoDeSaida(relatorio: Relatorio, falhar = false): 0 | 1 {
  return falhar && !relatorio.emDia ? 1 : 0;
}

/** O relatório legível. É o que o script imprime no stderr. */
export function formatarRelatorio(relatorio: Relatorio, falhar = false): string {
  const niveis = Object.keys(relatorio.porNivel)
    .map(Number)
    .sort((a, b) => a - b)
    .map(
      (n) =>
        `${relatorio.porNivel[n]?.original ?? 0}/${relatorio.porNivel[n]?.traducao ?? 0} H${n}`,
    )
    .join(" · ");

  const linhas: string[] = [
    `RELATÓRIO DE DEFASAGEM — ${relatorio.original} → ${relatorio.traducao}`,
    "",
    `  original: ${relatorio.linhas.original} linhas · ${relatorio.secoes.original} seções · ${relatorio.blocos.original} blocos de código`,
    `  tradução: ${relatorio.linhas.traducao} linhas · ${relatorio.secoes.traducao} seções · ${relatorio.blocos.traducao} blocos de código`,
    `  seções por nível (original/tradução): ${niveis}`,
    "",
  ];

  if (relatorio.emDia) {
    linhas.push("estrutura das seções: em dia (mesma contagem por nível, nos dois lados)", "");
  }

  if (!relatorio.blocosComparados) {
    linhas.push(
      "blocos de código: NÃO comparados — as seções de nível 2 divergem, então o",
      "  ordinal da seção não ancora o bloco. Conserte a estrutura e rode de novo.",
      "",
    );
  }

  const faltandoNaTraducao = relatorio.achados.filter((a) => a.lado === "traducao");
  const faltandoNoOriginal = relatorio.achados.filter((a) => a.lado === "original");

  const bloco = (titulo: string, achados: readonly Achado[]) => {
    if (achados.length === 0) return;
    linhas.push(`${titulo}:`);
    for (const a of achados) {
      const rotulo = a.tipo === "secao" ? "seção" : "bloco de código";
      const nomes = [a.secaoDoOriginal, a.secaoDaTraducao]
        .filter((n) => n.length > 0)
        .map((n) => `"${n}"`)
        .join(" / ");
      linhas.push(`  • ${a.quantidade} ${rotulo}(s) — ${nomes || "(sem nome provado)"}`);
      linhas.push(`    ${a.detalhe}`);
    }
    linhas.push("");
  };

  bloco("falta na tradução (o original tem e ela não)", faltandoNaTraducao);
  bloco("falta no original (a tradução tem e ele não)", faltandoNoOriginal);

  if (relatorio.emDia) {
    linhas.push("resultado: em dia — nada a defasar.");
  } else if (falhar) {
    linhas.push("resultado: DEFASADO — opção --falhar ativa (código de saída 1).");
  } else {
    linhas.push("resultado: DEFASADO — este relatório NÃO bloqueia merge (código de saída 0).");
  }
  if (!falhar) {
    linhas.push("para virar gate, rode com --falhar (decisão de quem paga o custo da tradução).");
  }

  return linhas.join("\n");
}
