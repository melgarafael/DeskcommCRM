import { mesmasFotosDoFeed } from "@/lib/catalogo/foto-do-feed";
import { lerFeedXml } from "@/lib/catalogo/feed-xml";
import { MAXIMO_DE_FOTOS } from "@/lib/catalogo/fotos";
import { parseCsvComEstado } from "@/lib/csv/texto";
import { precoParaCentavos } from "@/lib/schemas/produtos";

/**
 * A FONTE DE CATÁLOGO SINCRONIZADA — o feed da revenda vira PLANO de rodada.
 *
 * ─── O gesto real (issue #3587, fatia 2) ────────────────────────────────────
 *
 * A revenda já publica o estoque dela num feed JSON (ou CSV) que o site consome.
 * O que ela NÃO quer é reimportar planilha a cada mudança de preço: quer que o
 * CRM descubra sozinho o que nasceu, o que mudou de preço e o que saiu de linha.
 * Este módulo é a régua dessa descoberta, e ele é PURO de propósito — sem banco,
 * sem rede, sem `fetch` — para que a regra rode em teste unitário em todo `pnpm
 * test` e não dependa de PostgREST para ser verdadeira.
 *
 * ─── Três decisões que o resto do arquivo defende ───────────────────────────
 *
 * 1. **O id externo é a CHAVE.** Não o nome (muda de grafia a cada revisão do
 *    anúncio) e não a posição no feed (muda quando o fornecedor reordena). Sem
 *    id externo o item é RECUSADO — um catálogo que casa por nome duplica
 *    produto, e produto duplicado é dois preços para o mesmo item na conversa
 *    com o cliente.
 *
 * 2. **O que saiu do feed é DESATIVADO, nunca apagado.** A linha do produto é
 *    referenciada por histórico de conversa e por proposta enviada; apagá-la
 *    deixaria a proposta apontando para o nada. Quem sai de linha vira
 *    `ativo = false`, e a tela continua mostrando o que existiu.
 *
 * 3. **A rodada não aborta por causa de um item.** Item sem preço legível, id
 *    repetido ou foto que não é URL entram em `errosPorItem` com o motivo, e os
 *    outros itens entram normalmente. Recusar o feed inteiro por uma linha
 *    deixaria a revenda sem sincronizar nada por causa de um anúncio torto.
 *
 * ─── O que o feed NÃO decide ────────────────────────────────────────────────
 *
 * Preço é comparado em CENTAVOS (`precoParaCentavos`, a mesma régua da planilha
 * e do schema da API): "R$ 1.000,00", "1000" e "1.000" são o mesmo número, e um
 * feed que reescreve a formatação não pode reescrever o produto. Fotos são
 * comparadas NA ORDEM, porque a primeira é a capa. E a coluna de foto ausente
 * (ou a célula vazia) NÃO apaga a foto que a tela gravou — o feed só fala do que
 * ele traz.
 */

export const FORMATOS_DO_FEED = ["json", "csv", "xml"] as const;
export type FormatoDoFeed = (typeof FORMATOS_DO_FEED)[number];

/** Os campos que o feed pode alimentar. `id_externo` é obrigatório em todo item. */
export const CAMPOS_DO_FEED = [
  "id_externo",
  "nome",
  "preco",
  "descricao",
  "fotos",
  "quantidade",
] as const;
export type CampoDoFeed = (typeof CAMPOS_DO_FEED)[number];

/**
 * Campo do produto → chave do item no feed. O que não estiver mapeado usa os
 * apelidos abaixo, que são os nomes que os feeds de revenda realmente usam (em
 * português, inglês e espanhol). O mapeamento explícito TIRA o campo dos
 * apelidos: quem disse "o nome está em `title`" não quer que `nome` também
 * case — duas colunas no mesmo posto é a segunda verdade sobre o campo.
 */
export type MapeamentoDoFeed = Partial<Record<CampoDoFeed, string>>;

const APELIDOS: Record<CampoDoFeed, readonly string[]> = {
  id_externo: [
    "id_externo",
    "id externo",
    "external_id",
    "external id",
    "externalid",
    "id",
    "g_id",
    "g_sku",
    "codigo",
    "código",
    "sku",
    "ref",
    "referencia",
    "referência",
    "codigo externo",
  ],
  nome: ["nome", "name", "titulo", "título", "title", "g_title", "produto", "product", "nombre", "producto"],
  preco: [
    "preco",
    "preço",
    "price",
    "g_price",
    "valor",
    "precio",
    "preco de venda",
    "preco_cents",
    "preco em centavos",
  ],
  descricao: ["descricao", "descrição", "description", "g_description", "descripcion", "descripción"],
  fotos: [
    "fotos",
    "foto",
    "imagem",
    "imagens",
    "image",
    "images",
    "image_link",
    "g_image_link",
    "photo",
    "photos",
    "url da foto",
    "urls das fotos",
    "url_da_foto",
  ],
  quantidade: [
    "quantidade",
    "estoque",
    "stock",
    "g_stock",
    "qty",
    "quantity",
    "g_quantity",
    "cantidad",
    "existencias",
  ],
};

/** O que já existe no catálogo da organização — o outro lado da comparação. */
export interface ProdutoDoCatalogo {
  id: string;
  id_externo: string | null;
  nome: string;
  descricao: string | null;
  preco_cents: number;
  fotos: readonly string[] | null;
  quantidade: number;
  controla_estoque: boolean;
  ativo: boolean;
}

export interface ProdutoParaCriar {
  id_externo: string;
  /** `codigo` é a identidade da tabela (`organization_id, codigo`), derivada do id externo. */
  codigo: string;
  nome: string;
  descricao: string | null;
  preco_cents: number;
  /** URLs a baixar — `null` = o feed não falou de foto. */
  fotos: string[] | null;
  quantidade: number | null;
}

export interface CamposDoProduto {
  nome?: string;
  descricao?: string;
  preco_cents?: number;
  /** URLs a baixar e substituir, na ordem — só quando o feed trouxe foto. */
  fotos?: string[];
  quantidade?: number;
  /** Só `true`: o feed que manda quantidade é a fonte do estoque (#5605). */
  controla_estoque?: true;
}

export interface ProdutoParaAtualizar {
  id: string;
  id_externo: string;
  campos: CamposDoProduto;
  /** Os CAMINHOS gravados hoje — quem aplica reaproveita o que veio da mesma URL (#5604). */
  fotosAtuais: readonly string[] | null;
  /** Os nomes dos campos que mudaram — é o que a resposta mostra por item. */
  mudou: string[];
}

export interface ProdutoParaDesativar {
  id: string;
  id_externo: string;
  nome: string;
}

export interface ErroDoItem {
  /** O id externo quando existe; `#3` (posição no feed) quando é o que falta. */
  referencia: string;
  motivo: string;
}

export interface PlanoDaRodada {
  criar: ProdutoParaCriar[];
  atualizar: ProdutoParaAtualizar[];
  desativar: ProdutoParaDesativar[];
  inalterados: number;
  errosPorItem: ErroDoItem[];
  /**
   * A rodada INTEIRA recusada pelas travas da desativação (feed sem nenhum item
   * reconhecível, ou que desativaria mais da metade do que veio desta fonte).
   * `null` = pode aplicar. Com recusa, `desativar` vem vazio, e quem aplica não
   * aplica nada: o cron conta como falha (e para o aviso da Central), a rota
   * responde 422 e o "Conferir" da tela mostra o motivo.
   */
  recusa: string | null;
}

/**
 * O TETO PROPORCIONAL: uma leitura que desativaria MAIS DA METADE dos produtos
 * ativos vindos desta fonte é recusada inteira. Abaixo de `MINIMO_PARA_O_TETO`
 * ativos a regra não vale — num catálogo de 4 itens, tirar 3 de linha é
 * plausível; num de 400, tirar 300 é feed quebrado (paginação cortada, filtro
 * trocado no ERP). Quem quer mesmo desativar a maior parte faz pela tela de
 * Produtos, e a rodada seguinte já os encontra desativados.
 */
export const MINIMO_PARA_O_TETO = 10;

export interface ResumoDoPlano {
  criar: number;
  atualizar: number;
  desativar: number;
  inalterados: number;
  erros: number;
}

export function resumoDoPlano(plano: PlanoDaRodada): ResumoDoPlano {
  return {
    criar: plano.criar.length,
    atualizar: plano.atualizar.length,
    desativar: plano.desativar.length,
    inalterados: plano.inalterados,
    erros: plano.errosPorItem.length,
  };
}

type Tradutor = (texto: string) => string;
const semTraducao: Tradutor = (texto) => texto;

/** NFD sem acento, caixa baixa, separador único: "ID Externo" = "id_externo". */
function normalizarChave(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function campoDaChave(chave: string, mapeamento: MapeamentoDoFeed): CampoDoFeed | null {
  const alvo = normalizarChave(chave);
  for (const campo of CAMPOS_DO_FEED) {
    const explicito = mapeamento[campo];
    if (explicito !== undefined) {
      if (normalizarChave(explicito) === alvo) return campo;
      continue;
    }
    if (APELIDOS[campo].some((apelido) => normalizarChave(apelido) === alvo)) return campo;
  }
  return null;
}

/** Texto de célula/item: espaços colapsados e sem sobra nas pontas. */
function textoNormalizado(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "object") return "";
  return String(valor).replace(/\s+/g, " ").trim();
}

/** A chave de casamento: o id externo não diferencia maiúsculas, como o `codigo` da planilha. */
export function chaveDoIdExterno(id: string): string {
  return id.trim().toLowerCase();
}

/**
 * O código do produto, derivado do id externo — `catalog_products.codigo` é
 * `text` sem teto, mas o resto do sistema (schema da API, planilha) trata 60
 * como o limite prático. Passando disso, o corte leva uma assinatura do texto
 * INTEIRO: dois ids que só diferem depois do caractere 60 não podem virar o
 * mesmo produto (o índice único `(organization_id, codigo)` recusaria o
 * segundo e o item sumiria do catálogo sem explicação).
 */
const LIMITE_DO_CODIGO = 60;

function assinaturaDoTexto(texto: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function codigoDoIdExterno(id: string): string {
  const base = id.replace(/\s+/g, " ").trim();
  if (base.length <= LIMITE_DO_CODIGO) return base;
  const corte = base.slice(0, LIMITE_DO_CODIGO - 9).trimEnd();
  return `${corte}-${assinaturaDoTexto(base)}`;
}

/** Os esquemas que o servidor consegue baixar. `data:`/`file:` morreriam longe do item. */
const ESQUEMAS_DE_FOTO = new Set(["http:", "https:"]);

/**
 * As fotos do item, na ordem — ou a recusa do item.
 *
 * A recusa é do ITEM inteiro (como na planilha): guardar 3 das 5 fotos deixaria
 * a capa errada sem ninguém perceber, e o produto com a foto de outro anúncio é
 * pior que o item esperando a correção do feed.
 */
function fotosDoItem(
  valor: unknown,
  t: Tradutor,
): { ok: true; fotos: string[] | null } | { ok: false; motivo: string } {
  const brutas = Array.isArray(valor)
    ? valor.map((v) => textoNormalizado(v))
    : textoNormalizado(valor).split("|").map((v) => v.trim());
  // URL repetida é a MESMA foto: o nome no bucket sai da URL (`nomeDaFotoDoFeed`).
  const urls = [...new Set(brutas.filter((u) => u !== ""))];
  if (urls.length === 0) return { ok: true, fotos: null };

  if (urls.length > MAXIMO_DE_FOTOS) {
    return {
      ok: false,
      motivo: t("o item traz {quantidade} fotos — o produto aceita até {limite}")
        .replace("{quantidade}", String(urls.length))
        .replaceAll("{limite}", String(MAXIMO_DE_FOTOS)),
    };
  }

  for (const url of urls) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || !ESQUEMAS_DE_FOTO.has(parsed.protocol) || parsed.hostname === "") {
      return {
        ok: false,
        motivo: t('foto não reconhecida ("{url}") — use o endereço completo, começando com http:// ou https://').replace(
          "{url}",
          () => url,
        ),
      };
    }
  }
  return { ok: true, fotos: urls };
}

/** Quantidade inteira não negativa; célula vazia = "o feed não falou de estoque". */
function quantidadeDoItem(valor: unknown): { ok: true; quantidade: number | null } | { ok: false } {
  const texto = textoNormalizado(valor);
  if (texto === "") return { ok: true, quantidade: null };
  if (!/^(?:\d+|\d{1,3}([., \u00a0])\d{3}(?:\1\d{3})*)$/.test(texto)) return { ok: false };
  const numero = Number(texto.replace(/[., \u00a0]/g, ""));
  if (!Number.isInteger(numero) || numero < 0 || numero > 2_147_483_647) return { ok: false };
  return { ok: true, quantidade: numero };
}

export type LeituraDoFeed =
  | { ok: true; registros: Record<string, unknown>[]; formato: FormatoDoFeed }
  | { ok: false; motivo: string };

/** As chaves do envelope que os feeds usam quando o topo não é a lista. */
const ENVELOPES = ["itens", "items", "produtos", "products", "data"];

/**
 * O TEXTO do feed vira registros — e nada mais.
 *
 * JSON é o formato obrigatório; CSV entra pelo mesmo caminho porque o parser é
 * o RFC 4180 que o importador de contatos já usa (`parseCsv` detecta `,` e `;`,
 * e o Excel em português exporta com `;`). Copiar o parser para cá criaria a
 * segunda verdade sobre o que é um CSV.
 *
 * Um feed ilegível é RECUSA INTEIRA, e não "catálogo vazio": a diferença é a
 * única coisa que separa "a revenda não tem produtos" de "o site da revenda
 * respondeu uma página de erro em HTML" — e a segunda, tratada como a primeira,
 * desativaria o catálogo inteiro.
 */
/**
 * Preço do feed em centavos: aceita o formato padrão de `precoParaCentavos` e
 * também o padrão Google Merchant / Yampi com sigla ISO de moeda (`199.90 BRL`)
 * — só quando a sigla é a MOEDA DA ORGANIZAÇÃO. Descartar outra sigla gravaria
 * `29.90 USD` como R$ 29,90 numa loja em reais. Falha fechado para o resto.
 */
function precoDoFeed(valor: unknown, moeda: string | undefined): number | null {
  // A JSON number has no thousands separators. Require a round trip through
  // whole cents so 0.29 survives floating-point noise and 19.999 is rejected.
  if (typeof valor === "number") {
    const centavos = Math.round(valor * 100);
    return valor >= 0 && Number.isSafeInteger(centavos) && centavos / 100 === valor
      ? centavos
      : null;
  }

  const entrada = textoNormalizado(valor);
  const direto = precoParaCentavos(entrada);
  if (direto !== null) return direto;
  const sigla = /^(?:([A-Z]{3})\s+(.+)|(.+?)\s+([A-Z]{3}))$/i.exec(entrada.trim());
  if (!sigla || moeda === undefined) return null;
  if ((sigla[1] ?? sigla[4]!).toUpperCase() !== moeda.toUpperCase()) return null;
  return precoParaCentavos((sigla[2] ?? sigla[3]!).trim());
}

/** Explicit cent columns already use minor units. */
const CHAVES_PRECO_EM_CENTAVOS = new Set(["preco_cents", "preco_em_centavos"]);

function lerPrecoEmCentavos(entrada: string): number | null {
  if (!/^\d+$/.test(entrada)) return null;
  const centavos = Number(entrada);
  return Number.isSafeInteger(centavos) ? centavos : null;
}

/**
 * `g:sale_price_effective_date` ("início/fim", ISO-8601): a promoção só vale
 * dentro da janela. Data ilegível é janela FECHADA — dizer ao cliente o preço
 * de uma promoção que já acabou é pior que dizer o preço cheio.
 */
function promocaoVigente(janela: string, agora: Date): boolean {
  if (janela === "") return true;
  const pontas = janela.split("/").map((ponta) => Date.parse(ponta.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2")));
  if (pontas.length !== 2 || pontas.some((ponta) => Number.isNaN(ponta))) return false;
  return pontas[0]! <= agora.getTime() && agora.getTime() < pontas[1]!;
}

const CHAVES_PRECO_PROMOCIONAL = new Set(["sale_price", "g_sale_price"]);
const CHAVES_JANELA_DA_PROMOCAO = new Set(["sale_price_effective_date", "g_sale_price_effective_date"]);
const CHAVES_FOTOS_ADICIONAIS = new Set(["additional_image_link", "g_additional_image_link"]);

function urlsBrutas(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.map((v) => textoNormalizado(v)).filter((u) => u !== "");
  const texto = textoNormalizado(valor);
  if (texto === "") return [];
  return texto
    .split("|")
    .map((v) => v.trim())
    .filter((u) => u !== "");
}

export function lerFeed(conteudo: string, formato: FormatoDoFeed): LeituraDoFeed {
  const texto = conteudo.replace(/^\uFEFF/, "").trim();
  if (texto === "") return { ok: false, motivo: "O feed está vazio." };

  if (formato === "xml") {
    const xml = lerFeedXml(texto);
    if (!xml.ok) return xml;
    return { ok: true, registros: xml.registros, formato };
  }

  if (formato === "json") {
    let corpo: unknown;
    try {
      corpo = JSON.parse(texto);
    } catch {
      return { ok: false, motivo: "O feed não é um JSON válido." };
    }
    if (Array.isArray(corpo)) return { ok: true, registros: corpo as Record<string, unknown>[], formato };
    if (corpo !== null && typeof corpo === "object") {
      const envelope = corpo as Record<string, unknown>;
      for (const chave of ENVELOPES) {
        const lista = envelope[chave];
        if (Array.isArray(lista)) {
          return { ok: true, registros: lista as Record<string, unknown>[], formato };
        }
      }
    }
    return {
      ok: false,
      motivo: "O JSON do feed precisa ser uma lista de itens (ou trazer `itens`/`produtos` como lista).",
    };
  }

  const csv = parseCsvComEstado(texto);
  if (csv.aspasAbertas) {
    return { ok: false, motivo: "O CSV do feed terminou sem fechar as aspas de um campo." };
  }
  const linhas = csv.linhas.map(({ cells }) => cells).filter((linha) => linha.some((celula) => celula.trim() !== ""));
  if (linhas.length === 0) return { ok: false, motivo: "O feed está vazio." };
  if (linhas.length === 1) return { ok: false, motivo: "O CSV do feed só tem o cabeçalho." };

  const cabecalho = linhas[0]!;
  const registros: Record<string, unknown>[] = [];
  for (let i = 1; i < linhas.length; i += 1) {
    const linha = linhas[i]!;
    const registro: Record<string, unknown> = {};
    cabecalho.forEach((titulo, coluna) => {
      const chave = titulo.trim();
      if (chave !== "") registro[chave] = linha[coluna] ?? "";
    });
    registros.push(registro);
  }
  return { ok: true, registros, formato };
}

interface OpcoesDoPlano {
  existentes: readonly ProdutoDoCatalogo[];
  mapeamento?: MapeamentoDoFeed;
  t?: Tradutor;
  /**
   * De que formato os registros vieram. O `sale_price` é vocabulário do Google
   * Merchant e só vale no XML: num JSON/CSV que já existia, uma coluna com esse
   * nome trocaria o preço do produto na atualização sem ninguém ter pedido.
   */
  formato?: FormatoDoFeed;
  /** A moeda da organização: preço com sigla (`149.90 BRL`) só vale nela. */
  moeda?: string;
  /** O relógio da janela da promoção — o teste fixa; o resto usa o de agora. */
  agora?: Date;
}

/**
 * REGISTROS + o que já existe ⇒ o plano da rodada.
 *
 * Separado de `planejarFeed` porque quem já tem os registros na mão (a rota que
 * recebeu a lista inline, o teste) não precisa serializar nada.
 */
export function planejarRodada(registros: readonly unknown[], opcoes: OpcoesDoPlano): PlanoDaRodada {
  const t = opcoes.t ?? semTraducao;
  const mapeamento = opcoes.mapeamento ?? {};

  const porChave = new Map<string, ProdutoDoCatalogo>();
  for (const produto of opcoes.existentes) {
    if (produto.id_externo === null) continue;
    porChave.set(chaveDoIdExterno(produto.id_externo), produto);
  }

  const plano: PlanoDaRodada = { criar: [], atualizar: [], desativar: [], inalterados: 0, errosPorItem: [], recusa: null };
  /**
   * Todo id que o feed TROUXE, mesmo o do item recusado por preço ilegível: o
   * produto continua no feed, então desativá-lo seria mentir sobre o estoque.
   */
  const vistosNoFeed = new Set<string>();

  registros.forEach((registro, indice) => {
    const posicao = `#${indice + 1}`;
    if (registro === null || typeof registro !== "object" || Array.isArray(registro)) {
      plano.errosPorItem.push({ referencia: posicao, motivo: t("o item do feed não é um objeto") });
      return;
    }

    const registroObj = registro as Record<string, unknown>;
    const campos = new Map<CampoDoFeed, unknown>();
    let precoEmCentavos = false;
    let precoPromocional: string | null = null;
    let janelaDaPromocao = "";
    const fotosAdicionais: string[] = [];
    const promocaoDoMerchant = opcoes.formato === "xml" && mapeamento.preco === undefined;

    for (const [chave, valor] of Object.entries(registroObj)) {
      const chaveNorm = normalizarChave(chave);
      if (promocaoDoMerchant && CHAVES_PRECO_PROMOCIONAL.has(chaveNorm)) {
        const promo = textoNormalizado(valor);
        if (promo !== "" && precoPromocional === null) precoPromocional = promo;
      }
      if (promocaoDoMerchant && CHAVES_JANELA_DA_PROMOCAO.has(chaveNorm) && janelaDaPromocao === "") {
        janelaDaPromocao = textoNormalizado(valor);
      }
      if (mapeamento.fotos === undefined && CHAVES_FOTOS_ADICIONAIS.has(chaveNorm)) {
        fotosAdicionais.push(...urlsBrutas(valor));
      }
      const campo = campoDaChave(chave, mapeamento);
      // A PRIMEIRA coluna que casa vale: duas colunas no mesmo posto é feed
      // torto, e escolher a última faria a resposta depender da ordem das chaves.
      if (campo && !campos.has(campo)) {
        campos.set(campo, valor);
        if (campo === "preco") precoEmCentavos = CHAVES_PRECO_EM_CENTAVOS.has(chaveNorm);
      }
    }

    const idExterno = textoNormalizado(campos.get("id_externo"));
    if (idExterno === "") {
      plano.errosPorItem.push({
        referencia: posicao,
        motivo: t("item sem id externo — o feed precisa de uma coluna de identificação"),
      });
      return;
    }

    const chave = chaveDoIdExterno(idExterno);
    if (vistosNoFeed.has(chave)) {
      plano.errosPorItem.push({
        referencia: idExterno,
        motivo: t('id externo repetido no feed ("{id}") — só o primeiro vale').replace("{id}", () => idExterno),
      });
      return;
    }
    vistosNoFeed.add(chave);

    const nome = textoNormalizado(campos.get("nome"));
    if (nome === "") {
      plano.errosPorItem.push({ referencia: idExterno, motivo: t("item sem nome do produto") });
      return;
    }

    const precoBruto = campos.get("preco");
    const precoPromoCents =
      precoPromocional !== null && promocaoVigente(janelaDaPromocao, opcoes.agora ?? new Date())
        ? precoDoFeed(precoPromocional, opcoes.moeda)
        : null;
    const preco_cents = precoPromoCents ?? (precoEmCentavos
      ? lerPrecoEmCentavos(textoNormalizado(precoBruto))
      : precoDoFeed(precoBruto, opcoes.moeda));
    if (preco_cents === null) {
      const motivo = precoEmCentavos
        ? t('preço em centavos inválido ("{valor}") — use um número inteiro não negativo')
        : t('preço não reconhecido ("{valor}") — escreva assim: 5.499,00');
      plano.errosPorItem.push({
        referencia: idExterno,
        motivo: motivo.replace("{valor}", () => textoNormalizado(precoBruto)),
      });
      return;
    }

    const fotosEntrada = (() => {
      const principais = urlsBrutas(campos.get("fotos"));
      if (fotosAdicionais.length === 0) return campos.get("fotos");
      const combinadas = [...principais];
      for (const extra of fotosAdicionais) {
        if (combinadas.length >= MAXIMO_DE_FOTOS) break;
        if (!combinadas.includes(extra)) combinadas.push(extra);
      }
      return combinadas;
    })();
    const fotos = fotosDoItem(fotosEntrada, t);
    if (!fotos.ok) {
      plano.errosPorItem.push({ referencia: idExterno, motivo: fotos.motivo });
      return;
    }

    const quantidade = quantidadeDoItem(campos.get("quantidade"));
    if (!quantidade.ok) {
      plano.errosPorItem.push({
        referencia: idExterno,
        motivo: t('quantidade inválida ("{valor}") — use um número inteiro').replace(
          "{valor}",
          () => textoNormalizado(campos.get("quantidade")),
        ),
      });
      return;
    }

    const descricao = textoNormalizado(campos.get("descricao"));
    const atual = porChave.get(chave);

    if (!atual) {
      plano.criar.push({
        id_externo: idExterno,
        codigo: codigoDoIdExterno(idExterno),
        nome,
        descricao: descricao === "" ? null : descricao,
        preco_cents,
        fotos: fotos.fotos,
        quantidade: quantidade.quantidade,
      });
      return;
    }

    // ─── Comparação por VALOR, não por texto ─────────────────────────────────
    // Preço já está em centavos; foto é comparada com a ordem (a primeira é a
    // capa) pela URL de onde o caminho gravado veio, nunca URL contra caminho
    // (#5604); descrição vazia no feed não apaga a que a tela escreveu.
    const camposNovos: CamposDoProduto = {};
    const mudou: string[] = [];

    if (atual.nome !== nome) {
      camposNovos.nome = nome;
      mudou.push("nome");
    }
    if (descricao !== "" && (atual.descricao ?? "") !== descricao) {
      camposNovos.descricao = descricao;
      mudou.push("descricao");
    }
    if (atual.preco_cents !== preco_cents) {
      camposNovos.preco_cents = preco_cents;
      mudou.push("preco_cents");
    }
    if (fotos.fotos !== null) {
      if (!mesmasFotosDoFeed(atual.fotos, fotos.fotos)) {
        camposNovos.fotos = fotos.fotos;
        mudou.push("fotos");
      }
    }
    // Quantidade AUSENTE não mexe no estoque; a presente (zero inclusive) liga
    // o controle, porque o item pode ter nascido sem quantidade (#5605).
    if (quantidade.quantidade !== null && (atual.quantidade !== quantidade.quantidade || !atual.controla_estoque)) {
      camposNovos.quantidade = quantidade.quantidade;
      mudou.push("quantidade");
      if (!atual.controla_estoque) {
        camposNovos.controla_estoque = true;
        mudou.push("controla_estoque");
      }
    }

    /**
     * Produto que VOLTOU ao feed: reativar é parte de "atualizar". Sem isto, o
     * item reapareceria no feed e continuaria invisível para o agente — e quem
     * pôs o produto de volta não teria como saber que faltava um clique.
     */
    const reativar = atual.ativo === false;
    if (reativar) mudou.push("ativo");

    if (mudou.length === 0) {
      plano.inalterados += 1;
      return;
    }

    plano.atualizar.push({
      id: atual.id,
      id_externo: idExterno,
      campos: camposNovos,
      fotosAtuais: atual.fotos,
      mudou,
    });

  });

  // ─── O que saiu do feed ───────────────────────────────────────────────────
  // Só o que é DESTA fonte e está ATIVO: produto manual (`id_externo` nulo) não
  // é do feed, e o que já está desativado não tem o que desativar de novo.
  //
  // DUAS TRAVAS, as duas recusam a rodada inteira (ver `recusa`). Sem elas, um
  // feed quebrado na rodada automática tirava o catálogo da vista do agente,
  // sem ninguém clicar e sem ninguém ver:
  //  1. feed sem NENHUM item reconhecível (`[]` válido, ou toda linha recusada
  //     porque o sistema da revenda trocou o nome da coluna);
  //  2. o TETO PROPORCIONAL (`MINIMO_PARA_O_TETO`): mais da metade dos ativos.
  const ativos = [...porChave.values()].filter((produto) => produto.ativo);
  if (vistosNoFeed.size === 0) {
    if (ativos.length > 0) {
      plano.recusa = t("o feed não trouxe nenhum item reconhecível — nenhum produto foi desativado");
    }
    return plano;
  }
  for (const produto of ativos) {
    if (vistosNoFeed.has(chaveDoIdExterno(produto.id_externo!))) continue;
    plano.desativar.push({ id: produto.id, id_externo: produto.id_externo!, nome: produto.nome });
  }
  if (ativos.length >= MINIMO_PARA_O_TETO && plano.desativar.length * 2 > ativos.length) {
    plano.recusa = t(
      "o feed desativaria {quantidade} de {total} produtos ativos, mais da metade — nada foi aplicado. Confira o feed; para tirar esses produtos de linha, desative-os na tela de Produtos",
    )
      .replace("{quantidade}", String(plano.desativar.length))
      .replace("{total}", String(ativos.length));
    plano.desativar = [];
  }

  return plano;
}

export type ResultadoDoPlanejamento = { ok: true; plano: PlanoDaRodada } | { ok: false; motivo: string };

/** O atalho da rota e do cron: texto do feed direto para o plano. */
export function planejarFeed(
  entrada: { conteudo: string; formato: FormatoDoFeed } & OpcoesDoPlano,
): ResultadoDoPlanejamento {
  const leitura = lerFeed(entrada.conteudo, entrada.formato);
  if (!leitura.ok) return { ok: false, motivo: leitura.motivo };
  return {
    ok: true,
    plano: planejarRodada(leitura.registros, {
      existentes: entrada.existentes,
      mapeamento: entrada.mapeamento,
      t: entrada.t,
      formato: leitura.formato,
      moeda: entrada.moeda,
      agora: entrada.agora,
    }),
  };
}
