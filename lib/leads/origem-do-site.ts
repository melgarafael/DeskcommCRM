/**
 * A ORIGEM DA PÁGINA, QUANDO A PESSOA CHEGA PELO WHATSAPP.
 *
 * ─── O buraco que este arquivo tapa ─────────────────────────────────────────
 *
 * A atribuição de anúncio grava a plataforma de mídia e o id do anúncio a partir
 * do contexto que o canal entrega (o `referral` do clique no anúncio). Uma
 * landing page NÃO tem esse transporte: o link `wa.me/<numero>?text=...` abre o
 * WhatsApp pelo sistema operacional — sem cookie, sem referrer, sem sessão. As
 * UTMs morriam na página e a origem de site virava nada.
 *
 * O único fio que atravessa essa fronteira é o TEXTO da primeira mensagem. A
 * página embute nele um código curto; a ingestão o reconhece aqui.
 *
 * ─── Contrato (a página depende disto para o link funcionar) ────────────────
 *
 *   [dk1:<base64url(JSON)>]      JSON = só as chaves da lista de CHAVES_DE_UTM
 *
 * O marcador é VISÍVEL no texto pré-preenchido — é a opção que a própria issue
 * chama de "mais simples e auditável", e a escolha é revisável: o dia em que o
 * código precisa ficar oculto, muda o transporte, não este contrato.
 *
 * ─── Entrada NÃO CONFIÁVEL, e o que isso significa aqui ─────────────────────
 *
 * O texto do cliente é controlado por quem escreve: dá para digitar, copiar,
 * encaminhar, editar ou repetir o marcador de outra pessoa. Então:
 *
 *   1. nada disso AUTORIZA coisa alguma — é rótulo de origem, não permissão;
 *   2. o valor é limitado (lista fechada de chaves, teto do código inteiro em
 *      `TAMANHO_MAXIMO_DO_CODIGO`, teto por valor) e normalizado. O que não for
 *      chave de campanha não atravessa: nome, telefone, e-mail e documento
 *      ficam de fora por construção, não por filtro de última hora;
 *   3. VALE SÓ NA PRIMEIRA MENSAGEM do contato — a pergunta é feita no banco,
 *      em `ehAPrimeiraMensagemDoContato`, e não no texto que chegou;
 *   4. NÃO sobrescreve o primeiro toque: quem decide isso é a
 *      `fn_estampar_atribuicao_de_anuncio`, no banco, com a mesma guarda que já
 *      vale para anúncio pago — inclusive contra a origem de anúncio. Aqui não
 *      há regra de atribuição paralela;
 *   5. marcador ilegível é ignorado em silêncio, e a ingestão segue. A mensagem
 *      do cliente JÁ está gravada quando este código roda.
 */
import {
  fbcCompativelComFbclid,
  fbcDoCliqueDaPagina,
  fbclidInteiro,
  normalizarCookiesDoPixel,
  type CookiesDoPixelMeta,
} from "@/lib/plataformas-de-anuncio/meta/fbc";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** Versão do formato. O parser ignora qualquer outra, em vez de chutar. */
export const VERSAO_DO_CODIGO = "dk1";

/**
 * As chaves aceitas, e nada mais.
 *
 * Lista FECHADA de propósito: o marcador vem do texto do cliente, e um mapa
 * aberto viraria um depósito de qualquer coisa que alguém colar ali dentro —
 * com o agravante de que isso é lido meses depois como se fosse atribuição.
 */
export const CHAVES_DE_UTM = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  // Os três níveis abaixo da campanha. Quem opera tráfego lê "de onde veio" em
  // quatro níveis (campanha, conjunto, anúncio, posicionamento), e até aqui só o
  // primeiro atravessava — os outros três caíam na mesma peneira que um valor
  // colado à toa. Na Meta eles saem das macros dinâmicas de URL do anúncio.
  "utm_adset",
  "utm_ad",
  "utm_placement",
  "gclid",
  "fbclid",
] as const;

/**
 * Teto por valor. Nada legítimo chega perto disso; colagem aleatória chega.
 *
 * Vale para os rótulos de campanha. O `fbclid` tem regra própria
 * (`fbclidInteiro`, até 512): ele é identificador de clique, e os da Meta
 * passam de 200 caracteres. Cortado aqui, virava um `fbc` que não casa com
 * clique nenhum (#5190).
 */
const TAMANHO_MAXIMO_DO_VALOR = 200;

/**
 * Teto do código INTEIRO — o "tamanho máximo" do contrato, com um número só.
 *
 * Os dois lados bebem daqui: o gerador recusa o que passaria do teto e o parser
 * ignora o que chegou maior. Enquanto foram dois números separados, a página
 * podia montar um link que a ingestão descartava em silêncio — um defeito que
 * não dói em teste nem em log, dói na atribuição de quem confiou no link.
 *
 * O número: o pior caso plausível são as nove chaves de rótulo no teto de valor
 * (200 caracteres cada) mais um `fbclid` no teto dele (512), que dão 3284
 * caracteres de base64url em ASCII e cabem aqui dentro. O que passar do teto é
 * RECUSADO, nunca truncado — cortar a UTM no meio gravaria uma campanha que
 * ninguém montou.
 *
 * O teto NÃO subiu quando `utm_adset`, `utm_ad` e `utm_placement` entraram: as
 * três chaves novas custam 861 caracteres, e a folga de 3000 já as cobria. Subiu
 * de 3000 para 3400 quando o `fbclid` passou a atravessar inteiro (#5190): com
 * 512 caracteres o pior caso foi de 2868 para 3284, e a folga antiga acabou.
 */
export const TAMANHO_MAXIMO_DO_CODIGO = 3400;

export interface OrigemDaPagina {
  /** Só chaves de `CHAVES_DE_UTM`, já normalizadas, e nunca vazio. */
  utm: Record<string, string>;
  /**
   * Quando o marcador foi lido — do relógio de quem INGERE, não da página.
   *
   * A página não tem como provar quando gerou o código, e um campo de tempo
   * vindo do texto seria mais um valor que o cliente escolhe. `null` quando o
   * chamador não tem relógio à mão (o banco carimba o `updated_at` de qualquer
   * forma).
   */
  capturadaEm: string | null;
  /**
   * Quando o servidor gravou o CLIQUE que trouxe estas UTMs (`created_at` da
   * linha em `meta_ads_click_refs`). Só existe no caminho do `[ref:]`; o
   * `[dk1:]` não tem clique gravado, e aí o `fbclid` é visto pela primeira vez
   * na leitura da mensagem (`capturadaEm`). É o instante que entra no `fbc`.
   */
  cliqueEm?: string | null;
  /**
   * Cookies `_fbc`/`_fbp` gravados pelo Pixel da Meta na página e capturados no
   * clique (`meta_ads_click_refs.query_raw`, #5391). Ficam fora de `utm` para
   * não entrarem como rótulo de campanha nem no `[dk1:]`.
   */
  cookiesDoPixel?: CookiesDoPixelMeta;
}

const RE_DO_CODIGO = new RegExp(
  `\\[${VERSAO_DO_CODIGO}:([A-Za-z0-9_-]{1,${TAMANHO_MAXIMO_DO_CODIGO}})\\]`,
);

/**
 * Normaliza `{"  UTM_SOURCE  ": " ig "}` → `{ utm_source: "ig" }`.
 *
 * Exportada porque a rota de captura de UTM da Meta
 * (`app/api/v1/anuncios/meta/[org]/route.ts`) guarda EXATAMENTE as mesmas
 * chaves, com o mesmo teto por valor: dois normalizadores para o mesmo dado
 * dariam duas listas de chaves aceitas, e a da rota envelheceria calada no dia
 * em que `CHAVES_DE_UTM` ganhasse a próxima chave.
 */
export function normalizarUtm(carga: unknown): Record<string, string> {
  if (!carga || typeof carga !== "object" || Array.isArray(carga)) return {};
  const utm: Record<string, string> = {};
  for (const [bruta, valor] of Object.entries(carga as Record<string, unknown>)) {
    const chave = bruta.trim().toLowerCase();
    if (!(CHAVES_DE_UTM as readonly string[]).includes(chave)) continue;
    if (typeof valor !== "string") continue;
    // O `fbclid` atravessa INTEIRO ou não atravessa: cortar um identificador
    // de clique gravaria um clique que não existe.
    const limpo =
      chave === "fbclid"
        ? (fbclidInteiro(valor) ?? "")
        : valor.trim().slice(0, TAMANHO_MAXIMO_DO_VALOR);
    if (limpo === "") continue;
    utm[chave] = limpo;
  }
  return utm;
}

/**
 * O código que a página embute no `?text=` do `wa.me`.
 *
 * Chaves ordenadas para o mesmo mapa render sempre o mesmo código — duas UTMs
 * iguais em ordem diferente não são duas origens. Devolve `null` quando não
 * sobra nada válido, e também quando o resultado passaria de
 * `TAMANHO_MAXIMO_DO_CODIGO`: não se gera um marcador que o parser recusa.
 */
export function montarCodigoDeOrigemDoSite(utm: Record<string, string>): string | null {
  const normalizado = normalizarUtm(utm);
  if (Object.keys(normalizado).length === 0) return null;
  const ordenado: Record<string, string> = {};
  for (const chave of [...Object.keys(normalizado)].sort()) ordenado[chave] = normalizado[chave]!;
  const carga = Buffer.from(JSON.stringify(ordenado), "utf8").toString("base64url");
  // O teto é conferido AQUI também, e não só no parser: sem isto a página monta
  // um link que a ingestão recusa calada, e quem montou não tem como descobrir.
  if (carga.length > TAMANHO_MAXIMO_DO_CODIGO) return null;
  return `[dk${VERSAO_DO_CODIGO.slice(2)}:${carga}]`;
}

/**
 * Procura o código no texto e devolve a origem — ou `null`.
 *
 * Nunca lança. Este caminho roda no meio da ingestão, depois de a mensagem do
 * cliente já estar gravada: uma exceção aqui viraria erro para o provider, e
 * ele reenviaria a mensagem — trocaríamos um rótulo de origem faltando por uma
 * tempestade de reentregas.
 */
export function extrairOrigemDaPagina(texto: string | null | undefined): OrigemDaPagina | null {
  if (!texto) return null;
  const achado = RE_DO_CODIGO.exec(texto);
  if (!achado?.[1]) return null;
  try {
    const json = Buffer.from(achado[1], "base64url").toString("utf8");
    const utm = normalizarUtm(JSON.parse(json));
    if (Object.keys(utm).length === 0) return null;
    return { utm, capturadaEm: null };
  } catch {
    // Marcador truncado, carga que não é JSON, base64 que não decodifica:
    // tudo isso é "não há origem nesta mensagem", e não um erro.
    return null;
  }
}

/**
 * Grava a origem da página no contato, pela função que já existe.
 *
 * ─── Por que passar pela `fn_estampar_atribuicao_de_anuncio` ────────────────
 *
 * Porque a regra de PRIMEIRO TOQUE já está implementada lá, e uma segunda
 * implementação desta regra, escrita aqui, divergiria dela — que é exatamente o
 * modo de falhar que custa caro neste domínio (o valor "correto" muda de card
 * para card sem ninguém notar).
 *
 * `ad_platform: "site"` é o que a função usa como marca de "já tem
 * atribuição": quem chegou de anúncio pago primeiro mantém o anúncio pago, e
 * quem chegou do site primeiro mantém o site. `ad_source_id` fica nulo de
 * propósito — origem de site não é anúncio, e não deve virar conversão.
 *
 * `utm_*` vão achatados no metadata junto do resto: é o formato que a leitura
 * de conversões e a ficha do contato já consomem.
 *
 * `inferencia` marca a origem que NÃO veio de um código no texto, e sim do
 * horário de um clique sem dono (`lib/leads/origem-por-horario.ts`). Ela vira
 * `origem_inferida_por` no metadata, para a ficha dizer que é dedução.
 *
 * ─── O `fbc` e o `fbp` ──────────────────────────────────────────────────────
 *
 * Quando o clique trouxe o cookie `_fbc` do Pixel (`cookiesDoPixel.fbc`), ele
 * vence o `fbc` remontado pelo `fbclid` apenas quando o clique NÃO tem `fbclid`
 * ou quando a cauda do cookie (tudo depois do terceiro ponto) é igual ao
 * `fbclid` inteiro do clique — ou igual a `<fbclid>.<sufixo>` da biblioteca de
 * parâmetros da Meta (2 a 8 caracteres de `[A-Za-z0-9_-]`) (#5391). Se o
 * navegador ainda carregava um `_fbc` de um clique antigo e a pessoa chegou
 * com um `fbclid` novo antes de o Pixel atualizar o cookie, vale o `fbc`
 * remontado do `fbclid` atual. Sem cookie compatível, o `fbc` continua sendo
 * montado AQUI a partir do `fbclid` e do instante em que o servidor viu o
 * clique (`cliqueEm`, ou a leitura do código quando não há clique gravado). O
 * `_fbp` válido do cookie é do navegador (não do clique) e é gravado como
 * `fbp`, preservando o sufixo opcional sem alteração. Origem deduzida pelo
 * horário NUNCA ganha `fbc` nem `fbp`: o clique ali pode ser de outra pessoa,
 * e identidade não se manda por palpite.
 */
export async function estamparOrigemDaPagina(
  admin: Admin,
  organizationId: string,
  contactId: string,
  origem: OrigemDaPagina,
  inferencia?: { inferidaPor: "horario"; sourceAnterior: string | null },
): Promise<boolean> {
  const cookies = inferencia ? {} : normalizarCookiesDoPixel(origem.cookiesDoPixel);
  const fbclidAtual = fbclidInteiro(origem.utm.fbclid);
  const cookieFbcCompativel =
    cookies.fbc && (!fbclidAtual || fbcCompativelComFbclid(cookies.fbc, fbclidAtual))
      ? cookies.fbc
      : null;
  const fbc = inferencia
    ? null
    : (cookieFbcCompativel ??
      fbcDoCliqueDaPagina(origem.utm.fbclid, origem.cliqueEm ?? origem.capturadaEm));
  const fbp = inferencia ? null : (cookies.fbp ?? null);
  const utm = Object.fromEntries(
    Object.entries(origem.utm).filter(([chave]) => chave !== "fbc" && chave !== "fbp"),
  );
  const { error } = await admin.rpc("fn_estampar_atribuicao_de_anuncio", {
    p_org: organizationId,
    p_contact: contactId,
    p_platform: "site",
    p_metadata: {
      ad_platform: "site",
      ad_source_id: null,
      origem: "site",
      origem_capturada_em: origem.capturadaEm,
      // `origem_inferida_source_anterior` é o que a origem deduzida desfeita devolve ao contato
      // (`desfazerOrigemDeduzida`): a estampa troca `source` para "site".
      ...(inferencia
        ? {
            origem_inferida_por: inferencia.inferidaPor,
            origem_inferida_source_anterior: inferencia.sourceAnterior,
          }
        : {}),
      ...utm,
      ...(fbc ? { fbc } : {}),
      ...(fbp ? { fbp } : {}),
    },
  });
  return !error;
}

/**
 * A origem só vale na PRIMEIRA mensagem do contato.
 *
 * ─── Por que isto existe, se o banco já guarda o primeiro toque ──────────────
 *
 * São duas regras diferentes, e a segunda não cobre a primeira. O banco impede
 * SOBRESCREVER uma origem já gravada; ele não impede que a origem de um link
 * encaminhado meses depois entre num contato que ainda não tinha atribuição
 * nenhuma. "Só na primeira mensagem" é mais estreito que "só o primeiro toque",
 * e é a condição que a decisão da issue #924 pede.
 *
 * A pergunta é feita no BANCO, não no texto: qual é a mensagem de ENTRADA mais
 * antiga deste contato? Chegada fora de ordem (histórico sincronizado, lote do
 * provider) não engana a resposta, porque a resposta é uma consulta — não um
 * relógio nem a ordem em que a ingestão chamou.
 *
 * ─── Reentrega (`messageId` nulo) ───────────────────────────────────────────
 *
 * Sem id não dá para perguntar "é esta linha que chegou agora?" — sobra o outro
 * caminho, mais estreito e por isso seguro: só estampa quando o contato tem UMA
 * única mensagem de entrada, e aí não há dúvida de qual é.
 *
 * ─── Falha de leitura devolve `false` ───────────────────────────────────────
 *
 * Na dúvida não se grava origem. O custo de uma origem faltando é um relatório
 * mais pobre; o de uma origem inventada é um número errado que ninguém vai
 * auditar depois — e este módulo trata o texto do cliente como não confiável.
 *
 * ─── O filtro de organização NÃO é dispensável aqui ─────────────────────────
 *
 * A consulta roda no client de ADMIN (service role), que passa por cima da RLS:
 * sem filtro explícito ela lê as mensagens de TODAS as organizações. O
 * `contact_id` de hoje é uuid e não colide entre tenants — e isso não é motivo
 * para dispensar o filtro. A alternativa é reavaliar, a cada leitura deste
 * arquivo, se a premissa de unicidade ainda vale; o filtro custa um `eq` e
 * torna a resposta sobre "este contato" uma resposta sobre "este contato desta
 * organização", que é a única pergunta que o domínio sabe fazer.
 *
 * A organização vem por PARÂMETRO, tirada do segredo do webhook que abriu a
 * conversa (`entrada.organizationId`), nunca do corpo da requisição — quem
 * escreve a mensagem escolhe o texto, não o tenant.
 */
export async function ehAPrimeiraMensagemDoContato(
  admin: Admin,
  organizationId: string,
  contactId: string,
  messageId: string | null,
): Promise<boolean> {
  const { data, count, error } = await admin
    .from("messages")
    .select("id", { count: "exact" })
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .eq("direction", "inbound")
    .order("sent_at", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error || !data) return false;
  if (messageId) return data.id === messageId;
  return (count ?? 0) === 1;
}
