/**
 * A foto do PERFIL da pessoa — onde mora, como se chama e como se serve.
 *
 * ─── Por que existe, e por que o campo «Avatar URL» não bastava ───────────────
 *
 * O Perfil só oferecia colar um link, e quem não é técnico não tem onde
 * hospedar a imagem: o link que a pessoa tem à mão (Google Drive, Instagram)
 * costuma ser de uma PÁGINA, não de uma imagem, e o avatar cai nas iniciais
 * (relato da issue #6002, instalação 1.143.0). Não é o CSP que barra: o
 * `img-src 'self' data: blob:` de `next.config.ts` viaja só no
 * `Content-Security-Policy-Report-Only`, que registra e não bloqueia — o CSP
 * aplicado não tem `img-src`.
 *
 * A saída é a mesma da mídia que o produto já guarda: o arquivo vai para o
 * Storage da instalação e é servido por uma rota SAME-ORIGIN, que já cabe no
 * `'self'` da política alvo se a observação virar enforce.
 *
 * ─── Bucket PRIVADO, e leitura pela rota ──────────────────────────────────────
 *
 * Diferente de `brand-logos` (público porque aparece no `/login`, sem sessão),
 * o avatar só é mostrado a quem está logado. Bucket `public = false` + zero
 * policy de `storage.objects`: quem escreve é o `service_role`, dentro da rota,
 * depois do gate de sessão; quem lê é a rota `[id]`, também com sessão. Nenhuma
 * policy nova, nenhum arquivo acessível por URL do Storage.
 *
 * ─── O CAMINHO e o ID PÚBLICO ────────────────────────────────────────────────
 *
 * Objeto: `perfil/<uuid-do-usuario>/<uuid-do-arquivo>` (sem extensão — o
 * `content-type` vai no upload e é ele que a rota devolve; extensão nenhuma
 * entra na decisão, então não há extensão para o cliente mentir).
 *
 * URL: `/api/v1/profile/avatar/<uuid-do-usuario>.<uuid-do-arquivo>`.
 *
 * O id público carrega as DUAS metades de propósito: a rota `[id]` precisa
 * reconstruir o caminho sem consultar o banco (o avatar não tem tabela própria,
 * mora no `user_metadata`), e o prefixo por usuário é o que torna a remoção
 * verificável — `podeApagarAvatar` só deixa apagar dentro da pasta de QUEM
 * PEDIU. O uuid do arquivo (e não um caminho fixo por usuário) impede que duas
 * trocas simultâneas se sobrescrevam e resolve o cache do navegador: URL nova a
 * cada troca, sem `?v=`.
 *
 * O formato é ancorado nas duas pontas e comparado com regex — nada de
 * `startsWith` sozinho, que aceitaria `../`. É a mesma disciplina de
 * `FORMA_DO_NOME_DO_LOGO` em `lib/branding/logo.ts`.
 */

/** Bucket privado, exclusivo de avatares de perfil. Criado na migration 9697. */
export const BUCKET_DO_AVATAR_DO_PERFIL = "profile-avatars";

/**
 * 2 MB — o MESMO número do `file_size_limit` do bucket (migration 9697) e do
 * `accept` da tela. Dois tetos diferentes fariam a rota aceitar o que o Storage
 * recusa, e a pessoa leria "erro ao subir a foto" em vez do motivo.
 *
 * 2 MB é o dobro do que uma foto de perfil precisa, e cabe num envio de celular
 * em rede ruim — a mesma régua da foto de contato (`lib/contacts/avatar-manual.ts`).
 */
export const TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL = 2 * 1024 * 1024;

/** O prefixo raiz do bucket. */
export const PREFIXO_DO_AVATAR = "perfil/";

/** Caminho da rota que serve o arquivo (same-origin, para o `img-src 'self'`). */
export const ROTA_DO_AVATAR = "/api/v1/profile/avatar/";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * A forma do id público: `<uuid-do-usuário>.<uuid-do-arquivo>`.
 *
 * As duas metades existem porque o caminho precisa ser reconstruível sem banco.
 * Ancorada nas duas pontas: nada de barra, nada de `..`, nada de extensão.
 */
const FORMA_DO_ID_PUBLICO = new RegExp(`^(${UUID})\\.(${UUID})$`);

/** A forma da ÚLTIMA parte do caminho — o arquivo, sozinho. */
const FORMA_DO_ARQUIVO = new RegExp(`^${UUID}$`);

/** As extensões que o caminho aceita no disco: nenhuma. Só o uuid. */

export type IdDoAvatar = { readonly userId: string; readonly arquivoId: string };

/** `perfil/<usuário>/<arquivo>`. */
export function caminhoDoAvatar(userId: string, arquivoId: string): string {
  return `${PREFIXO_DO_AVATAR}${userId}/${arquivoId}`;
}

/** `<usuário>.<arquivo>` — o id que viaja na URL. */
export function idPublicoDoAvatar(userId: string, arquivoId: string): string {
  return `${userId}.${arquivoId}`;
}

/**
 * A URL SAME-ORIGIN do avatar. Relativa de propósito: a instalação pode estar em
 * qualquer domínio (white-label), e URL absoluta amarraria o `avatar_url`
 * gravado ao host de hoje — o mesmo motivo pelo qual `brand-logos` grava
 * caminho e não URL.
 */
export function urlDoAvatar(userId: string, arquivoId: string): string {
  return `${ROTA_DO_AVATAR}${idPublicoDoAvatar(userId, arquivoId)}`;
}

/**
 * Lê um id público. `null` = não é um id nosso (formato errado), e quem chama
 * responde 404 sem tocar no Storage.
 */
export function lerIdPublicoDoAvatar(id: string): IdDoAvatar | null {
  const casou = FORMA_DO_ID_PUBLICO.exec(id);
  if (!casou) return null;
  return { userId: casou[1]!, arquivoId: casou[2]! };
}

/**
 * Extrai o id do avatar DESTA instalação a partir do `avatar_url` gravado.
 *
 * Serve para a remoção: o campo pode conter um link externo colado à mão (o
 * caminho antigo, que continua funcionando), e nesse caso NÃO há objeto nosso
 * para apagar. Só a URL no formato da rota, apontando para o PRÓPRIO usuário,
 * devolve id — qualquer outra coisa devolve `null`.
 */
export function idDoAvatarGravado(url: string | null | undefined, userId: string): string | null {
  const limpa = (url ?? "").trim();
  if (!limpa.startsWith(ROTA_DO_AVATAR)) return null;
  const id = lerIdPublicoDoAvatar(limpa.slice(ROTA_DO_AVATAR.length));
  if (!id) return null;
  return id.userId === userId ? id.arquivoId : null;
}

/**
 * Pode-se APAGAR este objeto? — a cerca que impede apagar arquivo de OUTRA
 * pessoa.
 *
 * O caminho apagado sai do `user_metadata` (via `idDoAvatarGravado`, já filtrado
 * pelo usuário da sessão), mas a asserção é repetida aqui porque a remoção roda
 * como `service_role`, que ignora RLS: um `avatar_url` adulterado por versão
 * antiga do produto, escrita direta no banco ou clone com dado legado não pode
 * virar um `remove()` na pasta alheia. O caminho é reconstruído do id, nunca
 * usado como veio — então esta função é a segunda opinião sobre a mesma forma.
 */
export function podeApagarAvatar(caminho: string | null | undefined, userId: string): boolean {
  const limpo = (caminho ?? "").trim();
  const prefixo = `${PREFIXO_DO_AVATAR}${userId}/`;
  if (!limpo.startsWith(prefixo)) return false;
  return FORMA_DO_ARQUIVO.test(limpo.slice(prefixo.length));
}

/** `true` quando o campo já aponta para um arquivo desta instalação. */
export function ehAvatarDestaInstalacao(url: string | null | undefined): boolean {
  const limpa = (url ?? "").trim();
  return limpa.startsWith(ROTA_DO_AVATAR) && lerIdPublicoDoAvatar(limpa.slice(ROTA_DO_AVATAR.length)) !== null;
}
