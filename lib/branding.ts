/**
 * Marca da instalação — nome e logo configuráveis pelo `.env`, SEM rebuild.
 *
 * Por que existe: quem instala o DeskcommCRM para clientes (agência, revendedor)
 * precisa da própria marca na interface. Fazer isso editando o código quebraria o
 * caminho de atualização — `update.sh` puxa a imagem nova e o patch local se perde,
 * que é exatamente a dor nº 1 de quem hospeda o próprio sistema. Configuração em
 * `.env` sobrevive a toda atualização.
 *
 * Vale para servidor (`process.env`) e navegador (`window.__PUBLIC_ENV__`, injetado
 * em runtime pelo `<PublicEnvScript/>`) — mesmo modelo de `lib/sentry/dsn.ts`.
 *
 * As variáveis NÃO são `NEXT_PUBLIC_*` de propósito: essas são queimadas no bundle
 * durante o `next build`, e o self-hoster roda uma imagem PRÉ-BUILDADA. A marca dele
 * nunca apareceria. É o mesmo motivo pelo qual a URL do Supabase é injetada em
 * runtime em vez de lida do bundle.
 */

export const DEFAULT_APP_NAME = "DeskcommCRM";

/**
 * O endereço do repositório do produto. NÃO é exportado de propósito: as únicas
 * saídas são `enderecoDoPedidoDeEstrela` e `enderecoDaDocumentacao`, as duas
 * atrás de `marcaEhADoProduto`, então não existe caminho para ele chegar a uma
 * tela sem passar pela marca. A catraca
 * de `tests/unit/branding.test.ts` cobra que este seja o único arquivo varrido
 * com o endereço (categoria de host `PRODUTO`).
 */
const ENDERECO_DO_PROJETO = "https://github.com/melgarafael/DeskcommCRM";

export type Branding = {
  /** Nome exibido na interface e nos títulos de página. */
  name: string;
  /** URL do logo, ou `null` quando a marca deve aparecer como texto. */
  logoUrl: string | null;
  /** Arte opcional preparada para o tema escuro; ausente preserva o logo padrão. */
  logoDarkUrl?: string | null;
  /** Primeira letra do nome — usada onde só cabe um caractere (sidebar recolhida). */
  initial: string;
  /**
   * O SÍMBOLO da marca — URL do ícone da aba que o operador subiu em
   * `/admin/marca` (`platform_branding.favicon_path`, migration 0443). É o que
   * cabe nos 64px da barra recolhida, onde o logotipo inteiro não cabe.
   *
   * Ausente ou `null` = nenhum arquivo subido (ou storage sem base), e o trilho
   * segue com `initial`. Não é campo de `resolveBranding`: a camada de marca
   * resolve nome/logo/cor, e o favicon é arquivo da INSTALAÇÃO, entregue à parte
   * pelo layout raiz — mesmo caminho do `<head>`.
   */
  simboloUrl?: string | null;
};

/**
 * Resolve a marca a partir dos valores crus. Função pura: recebe a fonte, não a
 * procura — assim o mesmo resolvedor serve servidor, navegador e teste.
 *
 * Valor vazio ou só com espaços cai no padrão. Isso importa porque `.env` gerado
 * por script costuma trazer a chave declarada e vazia (`APP_NAME=`), e tratar isso
 * como "marca sem nome" deixaria a interface em branco.
 */
export function resolveBranding(
  name: string | undefined | null,
  logoUrl: string | undefined | null,
): Branding {
  const resolvedName = (name ?? "").trim() || DEFAULT_APP_NAME;
  const resolvedLogo = (logoUrl ?? "").trim();
  return {
    name: resolvedName,
    logoUrl: resolvedLogo.length > 0 ? resolvedLogo : null,
    // Spread em vez de [0]: nome começando com emoji ou acento composto quebraria
    // no meio do code point e renderizaria caractere inválido.
    initial: ([...resolvedName][0] ?? DEFAULT_APP_NAME[0]!).toUpperCase(),
  };
}

/**
 * A marca da instalação — **SOMENTE em componente de servidor.**
 *
 * ⚠️ NÃO CHAME ISTO DE UM `"use client"`. Em client component use
 * `useMarcaDaInstalacao()` (`lib/branding/contexto.tsx`), que recebe a marca por
 * prop do servidor. A regra é vigiada por
 * `tests/unit/marca-sem-divergencia-de-hidratacao.test.tsx`, que varre todo
 * arquivo `"use client"` — comentário não reprova build, teste reprova.
 *
 * ── Por que a regra existe ───────────────────────────────────────────────────
 *
 * Esta função lê fontes DIFERENTES nos dois lados da fronteira, e as duas
 * deixaram de concordar. No navegador ela lê `window.__PUBLIC_ENV__`, que desde
 * a onda do logo carrega a marca RESOLVIDA (banco acima do `.env`). No servidor
 * — inclusive no SSR de um client component, onde `window` não existe — ela lê
 * `process.env`, que é só o `.env`. Numa instalação com logo gravado pela tela e
 * `APP_LOGO_URL` vazio (o caso normal de quem sobe logo pela tela), o SSR
 * renderizava o nome em `<span>` e o cliente hidratava um `<img>`: troca de tipo
 * de elemento, React #418 em toda tela, árvore descartada e regerada.
 *
 * No SERVIDOR esta função continua lendo somente o `.env`. Páginas que precisam
 * refletir a marca editada na tela devem usar `marcaDaSaida()` — por exemplo, o
 * login, cujo texto precisa acompanhar o título da aba. Os demais call sites
 * deste helper mantêm explicitamente o comportamento de fallback do ambiente.
 *
 * O ramo do navegador continua de pé porque a alternativa é pior: sem ele, um
 * client component que voltasse a chamar `branding()` cairia no padrão do
 * produto nos DOIS lados e mostraria a marca errada em SILÊNCIO. Divergir é
 * barulhento (o console acusa), e barulhento é o modo de falhar que se conserta.
 */
/**
 * A marca em vigor é a do PRODUTO — e é só então que o símbolo e o logotipo
 * de `lib/branding/desenho.ts` podem aparecer.
 *
 * Duas condições, e as duas são necessárias: sem logo configurado E com o nome
 * padrão. Quem só trocou o nome (para "Acme CRM") não pode receber um logotipo
 * que soletra outro nome; quem só subiu um logo já tem o dele na tela. Trocar a
 * cor de destaque não conta — a marca do produto continua sendo a que está
 * escrita, só pintada de outro jeito.
 */
export function marcaEhADoProduto(marca: Pick<Branding, "name" | "logoUrl">): boolean {
  return marca.logoUrl === null && marca.name === DEFAULT_APP_NAME;
}

/**
 * O pedido de estrela no GitHub: devolve o endereço do repositório quando o
 * pedido pode aparecer, e `null` quando não pode.
 *
 * Só o dono da instalação (`is_platform_admin`), e só quando a marca da
 * instalação E a da organização são a do produto — as duas, separadamente,
 * porque a pilha resolve por campo: uma organização que regravou o nome padrão
 * por cima de uma instalação revendida pareceria "do produto" na pilha inteira.
 * Quem compra de um revendedor nunca é pedido a dar estrela a um produto que
 * nem sabe que usa.
 */
export function enderecoDoPedidoDeEstrela(quem: {
  adminDaPlataforma: boolean;
  marcaDaInstalacao: Pick<Branding, "name" | "logoUrl">;
  marcaDaOrganizacao: Pick<Branding, "name" | "logoUrl">;
}): string | null {
  if (!quem.adminDaPlataforma) return null;
  if (!marcaEhADoProduto(quem.marcaDaInstalacao)) return null;
  if (!marcaEhADoProduto(quem.marcaDaOrganizacao)) return null;
  return ENDERECO_DO_PROJETO;
}

/**
 * O que vem DEPOIS do repositório num link já recebido, ou `null` se o link não
 * é do repositório do produto. Serve para VALIDAR o link de um recado
 * (`lib/recados/destinos.ts`), nunca para montar um: o endereço não sai daqui.
 * Quem mostra o link segue a mesma regra do pedido de estrela — com marca
 * própria ele não aparece (`lib/recados/painel.ts`).
 */
export function caminhoNoRepositorioDoProduto(link: URL): string | null {
  const repositorio = new URL(ENDERECO_DO_PROJETO);
  if (link.origin !== repositorio.origin || !link.pathname.startsWith(`${repositorio.pathname}/`)) return null;
  return link.pathname.slice(repositorio.pathname.length);
}

/**
 * O endereço de um guia no repositório do produto, ou `null` quando a marca da
 * instalação não é a do produto: numa instalação revendida, nem o painel de
 * quem a opera aponta para o GitHub do produto — mesma regra do pedido de
 * estrela. A tela recebe o link pronto e some com ele quando vem `null`.
 */
export function enderecoDaDocumentacao(
  caminho: string,
  marcaDaInstalacao: Pick<Branding, "name" | "logoUrl">,
): string | null {
  if (!marcaEhADoProduto(marcaDaInstalacao)) return null;
  const limpo = caminho.replace(/^\/+/, "");
  return `${ENDERECO_DO_PROJETO}/blob/main/${limpo}`;
}

export function branding(): Branding {
  if (typeof window !== "undefined") {
    const runtime = window.__PUBLIC_ENV__;
    return resolveBranding(runtime?.APP_NAME, runtime?.APP_LOGO_URL);
  }
  return resolveBranding(process.env.APP_NAME, process.env.APP_LOGO_URL);
}
