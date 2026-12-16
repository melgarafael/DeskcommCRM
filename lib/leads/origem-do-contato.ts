/**
 * OS QUATRO NÍVEIS DA ORIGEM, LIDOS DE UM JSONB QUE TEM DOIS VOCABULÁRIOS.
 *
 * ─── Por que existe uma tabela de precedência, e não um acesso direto ───────
 *
 * `contacts.source_metadata` é alimentado por DOIS caminhos, que gravam a mesma
 * coisa com nomes diferentes — e nenhum dos dois está errado:
 *
 *   - **site/LP** achata as UTMs cruas (`utm_campaign`, `utm_adset`, …), porque
 *     é isso que a página mandou e renomear ali perderia o nome que quem montou
 *     o link escolheu;
 *   - **clique-para-WhatsApp** grava o que a plataforma de anúncio devolve
 *     (`ad_title` hoje; `campaign_name`, `adset_name` e `ad_name` quando a
 *     resolução da hierarquia existir), porque o anúncio não passa por URL
 *     nenhuma e não há UTM para ler.
 *
 * Uma tela que lesse só um dos dois mostraria metade dos contatos vazia. Uma que
 * escolhesse por caminho ("veio de anúncio? então…") precisaria descobrir o
 * caminho, que é justamente o que o metadata não diz de forma confiável. Então a
 * regra é por CAMPO: a primeira chave que tiver valor vence, e a ordem coloca a
 * UTM na frente porque ela é o que o operador escreveu — o nome da plataforma é
 * o que sobra quando ninguém escreveu nada.
 *
 * ─── Posicionamento não existe no clique-para-WhatsApp ──────────────────────
 *
 * A Meta expõe *placement* só em breakdown de insights AGREGADO, nunca por
 * clique individual. Não é dado faltando: é dado que não existe na origem, e
 * nenhuma implementação nossa o produz. Por isso `semPosicionamentoDeAnuncio`
 * sai daqui — a tela precisa dizer isso ao lado do campo vazio, ou quem opera
 * vai procurar um defeito que não há.
 */

/**
 * `contacts.source` de quem entrou pelo "Sincronizar agenda do celular" (#2736).
 * Mora aqui, e não no serviço da agenda, porque a ficha e o filtro de origem
 * (telas de cliente) também a leem, e aquele módulo é de servidor.
 */
export const ORIGEM_AGENDA_DO_CELULAR = "whatsapp_agenda";

/** As chaves que respondem "de onde veio", antes de cair na coluna `source`. */
const CHAVES_DA_ORIGEM = ["utm_source", "ad_platform"] as const;

/**
 * A TAXONOMIA DO TIPO DE ORIGEM do contato (gap G12 — "sem a classificação
 * CTWA/Orgânico/Direto/Desconhecido"). Responde a pergunta que os quatro níveis
 * abaixo NÃO respondem: eles dizem *qual campanha/conjunto/anúncio*, mas não
 * *que CANAL trouxe o primeiro toque*. Os níveis ficam vazios num clique-para-
 * WhatsApp comum (o anúncio não passa por URL nenhuma) — e é justo ali que o
 * operador mais precisa saber "isto veio de anúncio ou de um post orgânico?".
 *
 * É um VOCABULÁRIO FECHADO de quatro tipos, e a regra mora num lugar só,
 * agnóstica de provider (doutrina de restrição de canal): quem decide é este
 * arquivo, a partir de dois fatos que a gravação JÁ produz — nenhum campo novo
 * é inventado aqui, nem no jsonb:
 *
 *   - `ctwa`          — clique-para-WhatsApp de ANÚNCIO PAGO: `ad_platform`
 *     é `meta_ads`/`google_ads` e o clique NÃO foi capturado numa página
 *     (o `ad_click_source` é ausente, não `"site"`). É o `referral`/
 *     `externalAdReply` — a pergunta de atribuição que a Meta CAPI responde.
 *   - `form`          — o toque veio de uma PÁGINA (formulário de landing,
 *     UTM na URL, ou o `ad_click_source: "site"` que a captura da página
 *     carimba mesmo quando a plataforma é de anúncio).
 *   - `direto`       — nenhum sinal de anúncio nem de página: um canal
 *     NOMEADO na coluna `contacts.source` (WhatsApp direto, Instagram, boca a
 *     boca). Orgânico por eliminação — é por isso que é "direto".
 *   - `desconhecido` — nem anúncio, nem página, nem nome de canal: o jsonb
 *     está vazio e a coluna não diz nada. A ficha mostra, em vez de fingir.
 */
export const TIPOS_DE_ORIGEM_DO_CONTATO = ["ctwa", "form", "direto", "desconhecido"] as const;
export type TipoDeOrigemDoContato = (typeof TIPOS_DE_ORIGEM_DO_CONTATO)[number];

/**
 * As chaves de UTM que, presentes não-vasias no jsonb, dizem "veio de página".
 * O mesmo conjunto que `metadadosDaAtribuicao` acha e grava — sem inventar um
 * segundo vocabulário aqui.
 */
const CHAVES_DE_UTM = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_adset",
  "utm_ad",
  "utm_term",
  "utm_content",
  "utm_placement",
] as const;

/**
 * Classifica o TIPO de origem de um contato, a partir do MESMO jsonb que os
 * quatro níveis leem. Puro e agnóstico de provider — os extratores de cada
 * transporte só decidem O QUE GRAVAR; a classificação da pergunta "que
 * canal" é uma só e mora aqui.
 *
 * A precedência é por SINAL POSITIVO, do mais específico ao mais vago:
 * anúncio pago > página > canal nomeado > nada. Um anúncio pago capturado na
 * página (`ad_click_source: "site"`) é `form`, não `ctwa` — é a MESMA marca
 * que `metadadosDaAtribuicao` carimba para o caminho de página, então os dois
 * lados nunca discordam. (Os quatro níveis acima continuam respondendo a
 * pergunta vizinha — *qual peça* —; esta responde *que canal*.)
 */
export function tipoDeOrigemDoContato(
  metadata: Record<string, unknown> | null | undefined,
  source: string,
): TipoDeOrigemDoContato {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const plataforma = texto(meta.ad_platform);
  const capturadoNaPagina = meta.ad_click_source === "site";
  const temUtm = CHAVES_DE_UTM.some((chave) => texto(meta[chave]) !== null);

  if (plataforma === "meta_ads" || plataforma === "google_ads") {
    return capturadoNaPagina ? "form" : "ctwa";
  }
  if (plataforma === "site" || temUtm) return "form";
  if (texto(source)) return "direto";
  return "desconhecido";
}

export interface OrigemDoContato {
  /**
   * O TIPO de origem (gap G12): `ctwa`, `form`, `direto` ou `desconhecido`.
   * `null` — nunca: é um vocabulário fechado, e `tipoDeOrigemDoContato`
   * sempre responde um dos quatro.
   */
  tipo: TipoDeOrigemDoContato;
  /** Nunca vazio: cai na coluna `source` do contato quando o jsonb não diz. */
  origem: string;
  /**
   * Os três níveis abaixo da origem, e o posicionamento. `null` quando o dado
   * não chegou — a ficha esconde a linha em vez de mostrar um travessão.
   *
   * São quatro campos nomeados, e não uma lista de `{ rotulo, valor }`, porque
   * o rótulo pertence à TELA: uma lista faria a ficha chamar `t(nivel.rotulo)`,
   * e `t()` com argumento não literal escapa do guardião de espanhol — a tabela
   * inteira poderia ficar sem tradução com o teste verde (issue #603).
   */
  googleAds: boolean;
  contaGoogle: string | null;
  palavraChave: string | null;
  campanha: string | null;
  conjunto: string | null;
  anuncio: string | null;
  posicionamento: string | null;
  /**
   * O contato veio de anúncio e o posicionamento não existe para ele.
   *
   * Falso quando não veio de anúncio (não há o que explicar) e falso quando o
   * posicionamento chegou pela URL (não há ausência para explicar).
   */
  semPosicionamentoDeAnuncio: boolean;
  /**
   * A origem foi DEDUZIDA pelo horário de um clique, não lida de um código no
   * texto: o cliente apagou o código ao editar a mensagem
   * (`lib/leads/origem-por-horario.ts`). A ficha avisa, porque é inferência.
   */
  inferidaPorHorario: boolean;
}

/** Texto não vazio, ou `null`. Número e booleano no jsonb não são rótulo. */
function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor.trim() : null;
}

function primeiro(
  metadata: Record<string, unknown>,
  chaves: readonly string[],
): string | null {
  for (const chave of chaves) {
    const valor = texto(metadata[chave]);
    if (valor) return valor;
  }
  return null;
}

function rotuloComId(rotulo: string | null, id: string | null): string | null {
  if (rotulo && id && rotulo !== id) return `${rotulo} (${id})`;
  return rotulo ?? id;
}

export function origemDoContato(
  metadata: Record<string, unknown> | null | undefined,
  source: string,
): OrigemDoContato {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const posicionamento = primeiro(meta, ["utm_placement"]);

  // "Veio de anúncio" é o que a `fn_estampar_atribuicao_de_anuncio` carimbou, e
  // não a presença de UTM: `ad_platform: "site"` é origem de site, que TEM
  // posicionamento quando a URL o trouxe. Só o clique-para-WhatsApp é o caso sem
  // o dado na origem.
  const plataforma = texto(meta.ad_platform);
  const deAnuncio = plataforma !== null && plataforma !== "site";
  const googleAds = (plataforma ?? source) === "google_ads";
  const campanha = primeiro(meta, ["utm_campaign", "campaign_name"]);
  const conjunto = primeiro(meta, ["utm_adset", "adset_name"]);
  const anuncio = primeiro(meta, ["utm_ad", "ad_name", "ad_title"]);

  return {
    tipo: tipoDeOrigemDoContato(metadata, source),
    origem: googleAds ? "google_ads" : primeiro(meta, CHAVES_DA_ORIGEM) ?? source,
    googleAds,
    contaGoogle: googleAds ? texto(meta.google_customer_id) : null,
    palavraChave: googleAds ? texto(meta.utm_term) : null,
    campanha: googleAds ? rotuloComId(texto(meta.utm_campaign), texto(meta.google_campaign_id)) : campanha,
    conjunto: googleAds ? rotuloComId(texto(meta.utm_adset), texto(meta.google_adgroup_id)) : conjunto,
    anuncio: googleAds
      ? rotuloComId(primeiro(meta, ["utm_ad", "utm_content"]), texto(meta.google_ad_id))
      : anuncio,
    posicionamento,
    semPosicionamentoDeAnuncio: deAnuncio && !googleAds && posicionamento === null,
    inferidaPorHorario: meta.origem_inferida_por === "horario",
  };
}
