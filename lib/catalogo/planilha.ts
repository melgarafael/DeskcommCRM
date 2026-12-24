import { MAXIMO_DE_FOTOS } from "@/lib/catalogo/fotos";
import { lerCsvDeImportacao } from "@/lib/csv/texto";
import { precoParaCentavos } from "@/lib/schemas/produtos";

/**
 * A PLANILHA DA LOJA — do arquivo que ela já tem para o catálogo.
 *
 * ─── Shared CSV parser ───────────────────────────────────────────────────────
 *
 * `lerCsvDeImportacao` detects the delimiter, supports quoted multiline values,
 * and rejects unclosed quotes before the import can modify any products.
 * This module maps the columns and validates their values.
 *
 * ─── A planilha vem suja, e recusar é a função ──────────────────────────────
 *
 * Loja de rua manda "R$ 5.499,00" e "5499", nome com espaço duplo, linha em
 * branco no meio e coluna com acento. Nada disso é erro da pessoa — é o formato
 * real. O que NÃO se aceita em silêncio é o ambíguo: preço que não dá para ler
 * vira linha recusada com o motivo, nunca um chute. Um chute aqui é preço
 * errado dito a um cliente depois.
 */

/**
 * Como cada coluna pode vir escrita. A primeira forma é a que a gente sugere.
 * As de espanhol (`nombre`, `precio`, `costo`, `cantidad`…) cumprem o que a tela
 * promete a quem a usa nesse idioma; a comparação tira acento e caixa dos dois
 * lados, então as formas novas entram sem acento.
 */
const COLUNAS: Record<string, readonly string[]> = {
  codigo: ["codigo", "código", "sku", "ref", "referencia", "referência", "cod"],
  nome: ["nome", "produto", "descricao", "descrição", "titulo", "título", "item", "nombre", "producto", "descripcion", "articulo"],
  preco: ["preco", "preço", "valor", "preco de venda", "preço de venda", "venda", "precio", "precio de venta", "venta"],
  custo: ["custo", "preco de custo", "preço de custo", "compra", "costo", "coste", "precio de costo", "precio de coste"],
  marca: ["marca", "fabricante"],
  categoria: ["categoria", "tipo", "departamento"],
  capacidade: ["capacidade", "armazenamento", "capacidad", "almacenamiento"],
  quantidade: ["quantidade", "estoque", "qtd", "qtde", "qty", "cantidad", "existencias", "stock"],
  /**
   * A FOTO POR URL (#3587). Uma coluna só, com um link — ou até 5 separados por
   * `|`, na ordem em que o agente deve mandá-los (o primeiro é a capa).
   *
   * Uma coluna por foto (`foto 1`, `foto 2`…) seria a segunda verdade sobre a
   * ORDEM: a planilha não diz qual coluna manda. E a vírgula não serve de
   * separador porque o CSV do Excel em português já usa `;` e o de outras
   * regiões usa `,` — `|` é o único que não colide com o arquivo.
   */
  fotos: [
    "foto",
    "fotos",
    "imagem",
    "imagens",
    "url da foto",
    "url da imagem",
    "urls das fotos",
    "foto url",
    "imagen",
    "imagenes",
  ],
};

function normalizarCabecalho(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Os cabeçalhos que DESCREVEM o produto — e que só nomeiam quando estão sozinhos. */
const DESCREVEM = new Set(["descricao", "descrição", "descripcion", "descripción"].map(normalizarCabecalho));

/** Qual campo do produto esta coluna da planilha representa? */
function campoDaColuna(cabecalho: string): string | null {
  const alvo = normalizarCabecalho(cabecalho);
  for (const [campo, formas] of Object.entries(COLUNAS)) {
    if (formas.some((f) => normalizarCabecalho(f) === alvo)) return campo;
  }
  return null;
}

/**
 * IDENTIDADE DO PRODUTO — é ela que faz reimportar ATUALIZAR em vez de duplicar.
 *
 * O código cabe em 60 caracteres (limite da coluna e do schema em
 * `lib/schemas/produtos.ts`). Passando disso, o corte seco entregava o MESMO
 * código a produtos diferentes: "…Tingidos Cor Manhã" e "…Tingidos Cor Noite"
 * compartilham os 60 primeiros caracteres, e a segunda linha era recusada como
 * código repetido — o produto não entrava no catálogo. O corte leva a
 * assinatura do texto INTEIRO, como o slug de pergunta em
 * `lib/webhooks/respondi.ts`.
 */
const LIMITE_DO_CODIGO = 60;

/** O mesmo teto da coluna e do schema (`lib/schemas/produtos.ts`). */
const LIMITE_DA_CAPACIDADE = 60;

/** 32 bits em hex, zero à esquerda: o tamanho não varia com o valor. */
const TAMANHO_DA_ASSINATURA = 8;

/** Espaço colapsado e sem sobra nas pontas: "IP15  128 " e "IP15 128" são a MESMA linha. */
function normalizarIdentidade(texto: string): string {
  return texto.replace(/\s+/g, " ").trim();
}

function codigoDoProduto(texto: string): string {
  const base = normalizarIdentidade(texto);
  if (base.length <= LIMITE_DO_CODIGO) return base;
  // trimEnd: o corte pode cair no meio de um espaço e deixar "… -a1b2c3d4".
  const corte = base.slice(0, LIMITE_DO_CODIGO - 1 - TAMANHO_DA_ASSINATURA).trimEnd();
  return `${corte}-${assinaturaDoTexto(base)}`;
}

/** FNV-1a de 32 bits: distinguir dois textos de prefixo igual, não resistir a ataque. */
function assinaturaDoTexto(texto: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(TAMANHO_DA_ASSINATURA, "0");
}

/**
 * O código NÃO diferencia maiúsculas: "IP15" e "ip15" são o MESMO produto.
 *
 * A busca que o agente usa para responder o cliente ignora a caixa
 * (`normalizar()` em `lib/catalogo/busca.ts`): dois produtos que só diferem
 * nela chegariam à conversa como um só, com dois preços. O índice do banco
 * compara o texto exato, então a regra é garantida AQUI e na rota de
 * importação, que compara com o catálogo já cadastrado (decisão do mantenedor
 * de 22/09/2026, #482).
 */
export function chaveDoCodigo(codigo: string): string {
  return codigo.toLowerCase();
}

/** Inteiro não negativo, no alcance de `catalog_products.quantidade` (Postgres integer). */
function quantidadeDaPlanilha(texto: string): number | null {
  if (texto === "") return 0;
  // Preserva milhares bem formados, mas não apaga sinal, fração ou texto:
  // `-5` e `2,5` não podem virar 5 e 25 unidades disponíveis para o agente.
  if (!/^(?:\d+|\d{1,3}([., \u00a0])\d{3}(?:\1\d{3})*)$/.test(texto)) return null;
  const quantidade = Number(texto.replace(/[., \u00a0]/g, ""));
  return Number.isInteger(quantidade) && quantidade <= 2_147_483_647 ? quantidade : null;
}

/** Os esquemas que apontam para um arquivo que o servidor pode buscar. */
const ESQUEMAS_DE_FOTO = new Set(["http:", "https:"]);

/**
 * A célula de foto: vazia (não fala nada sobre as fotos do produto) ou uma
 * lista de links separada por `|`, na ordem da capa.
 *
 * A recusa é da LINHA, como a do preço: guardar 3 das 5 fotos deixaria a capa
 * errada sem ninguém perceber, e o produto com uma foto que ninguém escolheu é
 * pior que a linha esperando a correção do arquivo.
 */
function fotosDaLinha(
  texto: string,
  t: (texto: string) => string,
): { fotos: string[] | null } | { motivo: string } {
  if (texto === "") return { fotos: null };

  const invalida = (url: string): { motivo: string } => ({
    motivo: t(
      'foto não reconhecida ("{url}") — use o endereço completo, começando com http:// ou https://',
    ).replace("{url}", () => url),
  });

  const urls = texto
    .split("|")
    .map((u) => u.trim())
    .filter((u) => u !== "");

  if (urls.length > MAXIMO_DE_FOTOS) {
    return {
      motivo: t(
        "a linha traz {quantidade} fotos — o produto aceita até {limite}. Deixe as {limite} primeiras na coluna.",
      )
        .replace("{quantidade}", String(urls.length))
        .replaceAll("{limite}", String(MAXIMO_DE_FOTOS)),
    };
  }

  for (const url of urls) {
    // `new URL` é a régua do que o `fetch` do servidor consegue abrir; esquema
    // `data:`/`file:`/`ftp:` passaria como string e morreria depois, longe da
    // linha que o escreveu.
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || !ESQUEMAS_DE_FOTO.has(parsed.protocol) || parsed.hostname === "") {
      return invalida(url);
    }
  }
  return { fotos: urls };
}

export interface LinhaImportada {
  /** A linha como a pessoa a vê na planilha: 1 é o cabeçalho. */
  linha: number;
  codigo: string;
  nome: string;
  preco_cents: number;
  /** Missing columns leave existing values alone. Explicitly blank cells still clear them. */
  custo_cents?: number | null;
  marca?: string | null;
  categoria?: string | null;
  /**
   * Só existe quando a planilha TEM a coluna e a empresa ligou o campo (célula
   * vazia vira null). Sem isso a chave some, e reimportar uma planilha antiga
   * não apaga a capacidade.
   */
  capacidade?: string | null;
  quantidade: number;
  controla_estoque: boolean;
  /**
   * O texto da coluna de descrição, quando a planilha traz uma AO LADO da de
   * nome (ver "quem nomeia ganha de quem descreve" em `lerPlanilha`). Ausente =
   * a planilha não falou de descrição, ou a célula veio vazia: a descrição já
   * gravada fica — a rota só escreve onde há texto.
   */
  descricao?: string;
  /**
   * As URLs das fotos, na ordem da planilha — o que a rota BAIXA e guarda em
   * `catalog-photos`. Ausente quando a planilha não fala de foto: é o que
   * mantém intacta a foto que a tela gravou.
   */
  fotos?: string[];
}

export interface ErroDaLinha {
  /** A linha como a pessoa a vê na planilha: 1 é o cabeçalho. */
  linha: number;
  motivo: string;
}

export interface ResultadoDaLeitura {
  produtos: LinhaImportada[];
  erros: ErroDaLinha[];
  /** Colunas que a planilha trouxe e este importador não conhece. */
  colunasIgnoradas: string[];
}

export function lerPlanilha(
  conteudo: string,
  t?: (text: string) => string,
  opcoes: { capacidade?: boolean } = {},
): ResultadoDaLeitura | { erro: string } {
  const _t = t || ((x) => x);
  const csv = lerCsvDeImportacao(conteudo);
  if (csv.erro !== undefined) return { erro: _t(csv.erro) };
  // `rowNumber` nasce antes de a linha em branco sair: é o número que a pessoa vê no arquivo.
  const linhas = csv.linhas.filter(({ cells }) => cells.some((c) => c.trim() !== ""));
  if (linhas.length === 0) return { erro: _t("A planilha está vazia.") };

  const cabecalho = linhas[0]!.cells;
  const mapa = new Map<number, string>();
  const colunasIgnoradas: string[] = [];
  cabecalho.forEach((titulo, i) => {
    const coluna = campoDaColuna(titulo);
    // Campo desligado na empresa: a coluna cai no aviso de colunas não usadas.
    const campo = coluna === "capacidade" && !opcoes.capacidade ? null : coluna;
    if (campo) mapa.set(i, campo);
    else if (titulo.trim() !== "") colunasIgnoradas.push(titulo.trim());
  });

  // ─── QUEM NOMEIA GANHA DE QUEM DESCREVE, EM QUALQUER ORDEM ────────────────
  //
  // `descricao`/`descripcion` caem em `nome` de propósito: a planilha que traz
  // só essa coluna tem de entrar, e recusá-la seria pior. Mas a planilha que
  // traz as DUAS — `nome` E `descricao` (ou `nombre` E `descripcion`) — tinha
  // duas colunas no posto de nome, e o vencedor era o acaso da ordem:
  //
  //   nome;descricao;preco  → nome = "Massageador"                       ✔
  //   descricao;nome;preco  → nome = "Com calor infravermelho e 3 vel…"  ✘
  //
  // O segundo é o catálogo inteiro com o título errado, sem erro nenhum na
  // tela — e o texto da descrição, que é o que o atendente de IA conta ao
  // cliente, não entrava em lugar nenhum. A coluna que descreve, quando há
  // outra que nomeia, vira o que ela é: a DESCRIÇÃO do produto.
  //
  // Só age com um vencedor claro: com duas colunas que nomeiam (ou duas que
  // descrevem), não há regra a aplicar e a primeira segue valendo.
  const indicesDeNome = [...mapa.entries()].filter(([, campo]) => campo === "nome").map(([i]) => i);
  if (indicesDeNome.length > 1) {
    const descreve = (i: number) => DESCREVEM.has(normalizarCabecalho(cabecalho[i] ?? ""));
    if (indicesDeNome.some((i) => !descreve(i))) {
      for (const i of indicesDeNome) if (descreve(i)) mapa.set(i, "descricao");
    }
  }

  const campos = new Set(mapa.values());
  // Sem nome ou sem preço não há catálogo — e dizer isso ANTES de processar 300
  // linhas é o que evita um relatório com 300 erros iguais.
  const faltando = ["nome", "preco"].filter((c) => !campos.has(c));
  if (faltando.length > 0) {
    // A recusa NOMEIA a coluna que falta, uma frase por combinação. Quem tem
    // `nome` e não tem preço, se ler "precisa de uma coluna de nome e de
    // preço", vai procurar a coluna que já tem — e o arquivo dele fica parado
    // na primeira tela do catálogo. A frase inteira é a chave de tradução: em
    // espanhol a ordem das palavras não é a mesma, e montar por pedaços
    // entregaria frase torta.
    const pedido =
      faltando.length === 2
        ? _t("A planilha precisa de uma coluna de nome e de preço. Encontrei: ")
        : faltando[0] === "nome"
          ? _t("A planilha precisa de uma coluna de nome. Encontrei: ")
          : _t("A planilha precisa de uma coluna de preço. Encontrei: ");
    return {
      erro:
        pedido + (cabecalho.filter((c) => c.trim()).join(", ") || _t("nenhuma coluna")) + ".",
    };
  }

  const produtos: LinhaImportada[] = [];
  const erros: ErroDaLinha[] = [];
  /** Chave sem caixa → a primeira linha que trouxe o código, como foi escrito ali. */
  const codigosVistos = new Map<string, { linha: number; codigo: string }>();

  for (let i = 1; i < linhas.length; i += 1) {
    const { cells: bruto, rowNumber: numeroNaPlanilha } = linhas[i]!;
    const valor = (campo: string): string => {
      for (const [idx, c] of mapa) if (c === campo) return (bruto[idx] ?? "").trim();
      return "";
    };

    const nome = valor("nome").replace(/\s+/g, " ");
    if (nome === "") {
      erros.push({ linha: numeroNaPlanilha, motivo: _t("sem nome do produto") });
      continue;
    }

    const preco_cents = precoParaCentavos(valor("preco"));
    if (preco_cents === null) {
      // O valor cru entra na mensagem: quem vai corrigir precisa achar a célula.
      erros.push({
        linha: numeroNaPlanilha,
        motivo:
          _t("preço não reconhecido (") + `"${valor("preco")}"` + ")" + _t(" — escreva assim: 5.499,00"),
      });
      continue;
    }

    const custoTexto = valor("custo");
    const custo_cents = custoTexto === "" ? null : precoParaCentavos(custoTexto);
    if (custoTexto !== "" && custo_cents === null) {
      erros.push({
        linha: numeroNaPlanilha,
        motivo: _t("custo não reconhecido (") + `"${custoTexto}"` + ")",
      });
      continue;
    }

    // Sem coluna, o produto NOVO nasce sem controle de estoque e o que já existe
    // guarda o saldo cadastrado (ver a rota de importação); célula vazia continua
    // sendo zero.
    const temColunaEstoque = campos.has("quantidade");
    const qtdTexto = valor("quantidade");
    const quantidade = quantidadeDaPlanilha(qtdTexto);
    if (quantidade === null) {
      erros.push({
        linha: numeroNaPlanilha,
        motivo: _t('quantidade inválida ("{valor}") — use um inteiro de 0 a 2147483647')
          .replace("{valor}", () => qtdTexto),
      });
      continue;
    }

    // Recusa com motivo, como o preço: cortar em silêncio gravaria uma capacidade
    // que a planilha não disse, e o agente a repetiria ao cliente.
    const capacidade = valor("capacidade");
    if (capacidade.length > LIMITE_DA_CAPACIDADE) {
      erros.push({ linha: numeroNaPlanilha, motivo: _t("capacidade com mais de 60 caracteres") });
      continue;
    }

    // Célula vazia não declara nada sobre a foto: reimportar a lista de preços
    // não pode apagar a foto que a pessoa subiu pela tela (mesmo cuidado que
    // `descricao` e `ativo` têm na rota). Quem traz link, manda na foto.
    const fotos = fotosDaLinha(valor("fotos"), _t);
    if ("motivo" in fotos) {
      erros.push({ linha: numeroNaPlanilha, motivo: fotos.motivo });
      continue;
    }

    // Sem código na planilha, o nome vira a identidade. É o que permite reimportar
    // a mesma planilha atualizando em vez de duplicar — que é o gesto real da
    // loja quando o preço muda. O corte em 60 caracteres fica em
    // `codigoDoProduto`: cortar AQUI, antes de colapsar os espaços, fazia dois
    // nomes longos chegarem ao banco com o mesmo código.
    // 2000 é o teto de `descricao` no schema do produto (`lib/schemas/produtos.ts`).
    const descricao = valor("descricao").slice(0, 2000).trim();
    const codigo = codigoDoProduto(valor("codigo") || nome);
    const anterior = codigosVistos.get(chaveDoCodigo(codigo));
    if (anterior) {
      // As DUAS linhas na mensagem: quem corrige precisa achar o par, e quando
      // a diferença é só a caixa ("IP15" e "ip15") o motivo não salta aos olhos.
      // A frase inteira é UMA chave com os valores como placeholder: traduzida
      // aos pedaços, cada trecho novo é mais uma chave que pode faltar.
      const frase =
        anterior.codigo === codigo
          ? _t('código repetido na planilha ("{codigo}") — já está na linha {linha}')
          : _t(
              'código repetido na planilha ("{codigo}") — já está na linha {linha}, escrito "{anterior}". Maiúsculas e minúsculas não mudam o código.',
            );
      const valores: Record<string, string> = {
        codigo,
        linha: String(anterior.linha),
        anterior: anterior.codigo,
      };
      // Uma passada só, com função: o código vem da planilha e um "$&" ou um
      // "{linha}" dentro dele não pode virar outra coisa.
      erros.push({
        linha: numeroNaPlanilha,
        motivo: frase.replace(/\{(codigo|linha|anterior)\}/g, (_, nome: string) => valores[nome]!),
      });
      continue;
    }
    codigosVistos.set(chaveDoCodigo(codigo), { linha: numeroNaPlanilha, codigo });

    produtos.push({
      linha: numeroNaPlanilha,
      codigo,
      nome,
      preco_cents,
      ...(campos.has("custo") ? { custo_cents } : {}),
      ...(campos.has("marca") ? { marca: valor("marca") || null } : {}),
      ...(campos.has("categoria") ? { categoria: valor("categoria") || null } : {}),
      ...(campos.has("capacidade") ? { capacidade: capacidade || null } : {}),
      quantidade,
      controla_estoque: temColunaEstoque,
      ...(descricao ? { descricao } : {}),
      ...(fotos.fotos ? { fotos: fotos.fotos } : {}),
    });
  }

  return { produtos, erros, colunasIgnoradas };
}
