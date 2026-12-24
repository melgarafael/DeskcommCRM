/**
 * O REGISTRO DE IDIOMAS — o único lugar onde um idioma existe.
 *
 * ─── O problema que ele resolve ────────────────────────────────────────────
 *
 * Antes deste arquivo, "o produto fala espanhol" estava escrito à mão em seis
 * lugares: a lista `IDIOMAS`, os nomes do seletor do topo, as opções do perfil,
 * as da organização, a tag BCP-47 e o casamento do `Accept-Language`. Um idioma
 * novo exigia lembrar de todos, e o PR #773 (chinês) mostrou o custo do outro
 * lado: acrescentar o código numa lista o fazia APARECER em todas elas no mesmo
 * commit em que entrava o primeiro caractere traduzido.
 *
 * ─── O nível é a promessa, e ele decide o que aparece ──────────────────────
 *
 * - `em_construcao`: está sendo traduzido. Não aparece em tela nenhuma, não é
 *   servido a ninguém e não reprova ninguém — quem acrescenta uma frase em
 *   português não precisa escrever a versão deste idioma.
 * - `telas_principais`: aparece, e a régua de "telas principais" é MEDIDA
 *   (`lib/i18n/telas-principais.ts`): as telas do menu lateral, e 2/3 das
 *   frases que elas alcançam. Quem declara este nível não é cobrado em toda
 *   frase — frase sem tradução cai no português (doc de decisão 18, 2 b).
 * - `completo`: aparece, e toda frase de tela precisa dele. É o nível do
 *   espanhol, e nada nele afrouxa.
 *
 * Quem decide o que é visível é o TIPO, não uma lista paralela: `Idioma` só
 * inclui códigos cujo nível aparece. Promover um idioma é mudar uma linha
 * aqui, e o compilador aponta cada lugar que passa a precisar dele (o `Locale`
 * de data em `datas.ts`, por exemplo).
 *
 * ─── Por que o `Locale` de data NÃO mora aqui ──────────────────────────────
 *
 * Este arquivo é importado por componente cliente e não pode arrastar os
 * objetos do `date-fns`; e `tests/unit/i18n-a-data-segue-o-idioma` só permite
 * importar `date-fns/locale` na camada de data. O mapa `Record<Idioma, Locale>`
 * de `datas.ts` segue exaustivo, e é ele que o compilador cobra na promoção.
 */

export type NivelDeIdioma = "em_construcao" | "telas_principais" | "completo";

export interface IdiomaRegistrado {
  /** O que se grava em `user_metadata.locale` e `organizations.locale`. */
  readonly codigo: string;
  /** Cada língua no nome dela própria: é assim que se reconhece a sua numa lista que você não sabe ler. */
  readonly nomeNativo: string;
  /** O que cabe no botão do topo, no espaço de um ícone. */
  readonly rotuloCurto: string;
  /** Para `Intl` e `toLocale*String`. */
  readonly tagBcp47: string;
  /** As subtags primárias do `Accept-Language` que levam a este idioma (`pt-PT` → `pt` → `pt-BR`). */
  readonly subtagsDoNavegador: readonly string[];
  readonly nivel: NivelDeIdioma;
  /** Quem responde pela tradução. `null` enquanto ninguém assumiu. */
  readonly mantenedor: string | null;
  /**
   * O idioma do qual este é VARIANTE — o que só difere no vocabulário.
   *
   * ─── Por que isto existe, e o que ele NÃO é ──────────────────────────────
   *
   * Duas línguas podem partilhar quase todo o texto: `pt-PT` e `pt-BR` são a
   * mesma língua com vocabulário e forma de tratamento diferentes ("contacto" e
   * "contato", "utilizador" e "usuário"). Sem esta ideia, a única forma de
   * servir a segunda era um catálogo completo — que cobra a variante em TODA
   * frase nova em português, exatamente o custo que a decisão do dono (doc 18,
   * 2 b) mandou evitar a partir do terceiro idioma.
   *
   * Declarada a base, o catálogo da variante traz SÓ as diferenças, e o que ele
   * não tiver cai na base — que é legível para quem lê a variante. É o que
   * `traduzir` já fazia com o texto português; a coluna diz de QUEM é o texto
   * que falta, e é ela que a régua de `telas_principais` mede
   * (`lib/i18n/telas-principais.ts`).
   *
   * A base tem de ser `completo`: uma variante de idioma pela metade herdaria
   * uma promessa que a base não cumpre. Quem cobra isso é
   * `tests/unit/i18n-pt-pt-e-variante.test.ts`.
   */
  readonly varianteDe?: string;
}

export const REGISTRO_DE_IDIOMAS = [
  {
    codigo: "pt-BR",
    nomeNativo: "Português (BR)",
    rotuloCurto: "PT",
    tagBcp47: "pt-BR",
    subtagsDoNavegador: ["pt"],
    nivel: "completo",
    mantenedor: "mantenedores do projeto",
  },
  {
    codigo: "pt-PT",
    nomeNativo: "Português (PT)",
    // "PT-PT" e não "PT": no seletor do topo o `pt-BR` já ocupa "PT", e dois
    // botões iguais não dizem qual está em vigor (issue #6017).
    rotuloCurto: "PT-PT",
    tagBcp47: "pt-PT",
    // `[]`: a variante não reivindica a subtag primária `pt`, que é da base —
    // quem chega com `pt` puro é servido pelo `pt-BR`, e o navegador que manda
    // `pt-PT` casa pela TAG INTEIRA (`parseAcceptLanguage`, em `./idiomas`).
    // Duas línguas na mesma subtag fariam a escolha depender da ordem do
    // arquivo, em silêncio (`tests/unit/idioma-aparece-pelo-nivel-do-registro`).
    subtagsDoNavegador: [],
    // Aparece com o catálogo de DIFERENÇAS: vocabulário e forma de tratamento.
    // A régua de telas principais mede a base (`varianteDe`), porque o que falta
    // no catálogo cai nela — e não em chave crua (issue #6017).
    nivel: "telas_principais",
    // `null`: ninguém ASSUMIU a manutenção do vocabulário europeu. Quem abriu a
    // issue (#6017) se ofereceu para contribuir, e nomeá-lo mantenedor sem que
    // ele tenha dito sim seria pôr o nome de outra pessoa numa promessa.
    mantenedor: null,
    varianteDe: "pt-BR",
  },
  {
    codigo: "es",
    nomeNativo: "Español",
    rotuloCurto: "ES",
    // `es` e não `es-ES`: o público é a América Latina, e com `es` puro o
    // navegador resolve pela região de quem lê.
    tagBcp47: "es",
    subtagsDoNavegador: ["es"],
    nivel: "completo",
    mantenedor: "mantenedores do projeto",
  },
  {
    codigo: "tr",
    nomeNativo: "Türkçe",
    rotuloCurto: "TR",
    tagBcp47: "tr",
    subtagsDoNavegador: ["tr"],
    // O primeiro idioma com catálogo completo (`lib/i18n/traducoes/tr.json`).
    // Entra em construção, como o chinês (doc de decisão 198). A carga por
    // idioma e a régua de telas principais já existem; falta a promoção.
    nivel: "em_construcao",
    mantenedor: "Agenterix (@nusretbayindir-stack)",
  },
  {
    codigo: "zh-CN",
    nomeNativo: "简体中文",
    rotuloCurto: "中",
    tagBcp47: "zh-CN",
    subtagsDoNavegador: ["zh"],
    // A tradução chega pelo PR #773, de @xxjjjj. Registrar o idioma antes do
    // catálogo é o que deixa o catálogo entrar sem aparecer para ninguém.
    nivel: "em_construcao",
    mantenedor: null,
  },
  {
    codigo: "uk",
    nomeNativo: "Українська",
    rotuloCurto: "UK",
    // `uk` e não `uk-UA`, pela mesma razão do `es` e do `fr`: o público é a
    // língua inteira, e com a tag pura o navegador resolve pela região de quem lê.
    tagBcp47: "uk",
    subtagsDoNavegador: ["uk"],
    // Em construção: o catálogo `lib/i18n/traducoes/uk.json` existe e é medido,
    // mas nada aparece para ninguém até a régua de telas principais passar.
    // Promover é mudar esta linha (e registrar o `Locale` de data em `datas.ts`).
    nivel: "em_construcao",
    // `null` até alguém assumir a manutenção do vocabulário; o nome não entra
    // numa promessa sem o consentimento de quem vai cumpri-la.
    mantenedor: null,
  },
  {
    codigo: "fr",
    nomeNativo: "Français",
    rotuloCurto: "FR",
    // `fr` e não `fr-FR`, pela mesma razão do `es`: o público é a francofonia
    // inteira (África, Europa, Canadá), não só a França (issue #6273).
    tagBcp47: "fr",
    subtagsDoNavegador: ["fr"],
    // Catálogo em `lib/i18n/traducoes/fr.json`, traduzido na ordem das telas
    // do menu lateral; glossário em `docs/i18n/fr-glossaire.md`. Aparece com a
    // régua de telas principais medida; o que falta cai no português.
    nivel: "telas_principais",
    mantenedor: null,
  },
  {
    codigo: "en",
    nomeNativo: "English",
    rotuloCurto: "EN",
    // `en` e não `en-US`, pela mesma razão do `es`: com a tag pura o navegador
    // resolve pela região de quem lê (data, número), em vez de impor os EUA.
    tagBcp47: "en",
    subtagsDoNavegador: ["en"],
    // Catálogo em `lib/i18n/traducoes/en.json`; a régua de telas principais
    // mede a cobertura antes de aparecer e mantém fallback em português.
    nivel: "telas_principais",
    mantenedor: null,
  },
] as const satisfies readonly IdiomaRegistrado[];

export type IdiomaDoRegistro = (typeof REGISTRO_DE_IDIOMAS)[number];

/** Um idioma cujo nível permite aparecer para quem usa. */
export type IdiomaVisivel = Extract<IdiomaDoRegistro, { nivel: "telas_principais" | "completo" }>;

/** O nível deste idioma deixa ele aparecer para quem usa? */
export function nivelApareceParaQuemUsa(nivel: NivelDeIdioma): boolean {
  return nivel !== "em_construcao";
}

function ehVisivel(idioma: IdiomaDoRegistro): idioma is IdiomaVisivel {
  return nivelApareceParaQuemUsa(idioma.nivel);
}

/** Os idiomas que aparecem, na ordem do registro — o padrão do produto primeiro. */
export const IDIOMAS_VISIVEIS: readonly IdiomaVisivel[] = REGISTRO_DE_IDIOMAS.filter(ehVisivel);

/** Os que ainda não aparecem: citados na mensagem dos gates, para quem contribui saber que não precisa deles. */
export const IDIOMAS_EM_CONSTRUCAO: readonly IdiomaDoRegistro[] = REGISTRO_DE_IDIOMAS.filter(
  (idioma) => !nivelApareceParaQuemUsa(idioma.nivel),
);

/**
 * Os dados de um idioma visível. O tipo garante que o código é visível; o
 * padrão do produto (a primeira linha do registro) é só a rede para um valor
 * que tenha escapado do tipo em tempo de execução — nunca uma tela quebrada.
 */
export function idiomaVisivelPorCodigo(codigo: IdiomaVisivel["codigo"]): IdiomaVisivel {
  return IDIOMAS_VISIVEIS.find((idioma) => idioma.codigo === codigo) ?? REGISTRO_DE_IDIOMAS[0];
}

/** A entrada do registro com este código — visível ou em construção. */
export function idiomaRegistrado(codigo: string): IdiomaDoRegistro | undefined {
  return REGISTRO_DE_IDIOMAS.find((idioma) => idioma.codigo === codigo);
}

/**
 * A BASE de uma variante — o idioma de que ela só carrega diferenças.
 *
 * `null` para quem não é variante. Os dois casos em que o registro não responde
 * com uma entrada (base citada que não existe) devolvem `null` em vez de lançar:
 * quem chama está no caminho de render e uma tela não pode morrer por causa
 * disso. Quem cobra o registro correto é o teste da fatia
 * (`tests/unit/i18n-pt-pt-e-variante.test.ts`), não o render.
 */
export function idiomaBaseDe(codigo: string): IdiomaDoRegistro | null {
  const proprio = idiomaRegistrado(codigo);
  if (!proprio || !("varianteDe" in proprio)) return null;
  const base = proprio.varianteDe;
  return base === undefined ? null : (idiomaRegistrado(base) ?? null);
}

/** Este idioma é variante de outro? — a pergunta que a régua faz. */
export function ehVariante(codigo: string): boolean {
  return idiomaRegistrado(codigo) !== undefined && idiomaBaseDe(codigo) !== null;
}
