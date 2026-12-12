/**
 * A foto do PERFIL da pessoa — onde mora, como se chama e como se reconhece.
 *
 * ─── Por que existe (#6002) ──────────────────────────────────────────────────
 *
 * O Perfil só oferecia colar uma URL. O CSP da instalação é `img-src 'self'
 * data: blob:` (`next.config.ts`), então QUALQUER host externo (Google Drive,
 * Instagram, Gravatar) é bloqueado pelo navegador: o `<AvatarImage>` do
 * `UserMenu` fica em branco e a pessoa continua nas iniciais. Quem não hospeda
 * imagem no domínio da própria instalação não tem como ter foto.
 *
 * A saída NÃO é abrir host no CSP — é guardar o arquivo no Storage desta
 * instalação e servi-lo por uma rota SAME-ORIGIN, que o `'self'` já aceita.
 *
 * ─── O bucket é o `whatsapp-media`, e reusar é o caminho seguro ─────────────
 *
 * Ele já é privado e a varredura de órfãos (`supabase/baseline.sql`, passo 2)
 * já alcança `<org>/avatars/…` — a segunda parte do caminho TEM de ser
 * `avatars` para que o arquivo continue sendo enxergado por essa varredura.
 * Um bucket novo exigiria policy própria, migration e entrada nas duas pontas;
 * esquecer uma seria pior que o defeito.
 *
 * ─── Tipo pelos BYTES, nunca pelo `file.type` ───────────────────────────────
 *
 * `file.type` é o `Content-Type` da parte multipart — o cliente escolhe. O tipo
 * sai da assinatura do arquivo (`farejarTipo`, de `lib/branding/logo-arquivo`),
 * a MESMA régua que o logo e a foto do contato já usam. SVG é recusado à parte
 * (`pareceSvg`): servido pelo nosso origin, ele executaria script.
 */
import {
  extensaoDe,
  farejarTipo,
  pareceSvg,
  type TipoDeLogo,
} from "@/lib/branding/logo-arquivo";

/** Mesmo bucket da mídia do WhatsApp: já é privado e a varredura de órfãos já o alcança. */
export const BUCKET_DO_AVATAR_DO_PERFIL = "whatsapp-media";

/**
 * Teto do arquivo enviado. 2 MB é o dobro do que uma foto de perfil precisa e
 * cabe num envio de celular em rede ruim — a mesma régua da foto de contato
 * (`lib/contacts/avatar-manual.ts`).
 */
export const TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL = 2 * 1024 * 1024;

/**
 * A URL SAME-ORIGIN que serve a foto (`GET /api/v1/profile/avatar`).
 *
 * Relativa de propósito: a instalação pode estar em qualquer domínio, e uma URL
 * absoluta amarraria o `avatar_url` gravado ao host de hoje. É este valor que
 * vai para `user_metadata.avatar_url`, lido pelo `<AvatarImage>` do `UserMenu`.
 */
export const URL_DO_AVATAR_DO_PERFIL = "/api/v1/profile/avatar";

/** A chave do `user_metadata` onde o caminho do objeto fica guardado. */
export const CHAVE_DO_CAMINHO_NO_METADATA = "avatar_storage_path";

/** UUID canônico (8-4-4-4-12), sem âncora de versão: a forma, não a versão. */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** A última parte do caminho: `<uuid>.<png|jpg>`, ancorada nas duas pontas. */
const FORMA_DO_ARQUIVO = new RegExp(`^${UUID}\\.(png|jpg)$`, "i");

/**
 * Caminho do objeto: `<orgId>/avatars/perfil/<uuid>.<png|jpg>`.
 *
 * O `uuid` no fim impede que duas trocas simultâneas se sobrescrevam e resolve
 * o cache do navegador (URL nova a cada foto). O prefixo por organização vem
 * do papel que já existe nas varreduras de órfãos e de mídia: `<org>/avatars/…`.
 */
export function caminhoDoAvatarDoPerfil(
  orgId: string,
  tipo: TipoDeLogo,
  uuid: string,
): string {
  return `${orgId}/avatars/perfil/${uuid}.${extensaoDe(tipo)}`;
}

/**
 * O caminho é um avatar de perfil DESTA organização, na forma exata?
 *
 * Existe porque a remoção roda como `service_role`, que ignora RLS: o caminho
 * anterior sai do `user_metadata` (escrito também por versão antiga do produto,
 * por escrita direta no banco ou por clone com dado legado) e não pode virar um
 * `remove()` na pasta de outra organização. A mesma asserção protege a leitura
 * assinada. `startsWith` sozinho aceitaria `../`; por isso o resto é conferido
 * com regex ancorada.
 */
export function ehCaminhoDoPerfil(
  caminho: string | null | undefined,
  orgId: string,
): caminho is string {
  const limpo = (caminho ?? "").trim();
  const prefixo = `${orgId}/avatars/perfil/`;
  if (!limpo.startsWith(prefixo)) return false;
  return FORMA_DO_ARQUIVO.test(limpo.slice(prefixo.length));
}

/**
 * Reexportados para que rota e teste leiam a MESMA régua de sniffing. Duplicar
 * a chamada em cada lado é como as duas pontas divergem na primeira mudança.
 */
export { farejarTipo, pareceSvg };
