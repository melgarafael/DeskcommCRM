/**
 * A IDENTIDADE DO CANAL GRAVADA NO METADATA DA SESSÃO (issue #5756).
 *
 * ─── O defeito que este arquivo fecha ───────────────────────────────────────
 *
 * `carregarCanalDoYoutube` (./comentarios.ts) lê `metadata.youtube_channel_id`
 * para saber de qual canal são os vídeos. Nada no produto gravava essa chave:
 * `store.ts` gravava só `social_platform`. Resultado medido pelo mantenedor em
 * #5773 — `git grep youtube_channel_id origin/main -- lib app workers` volta
 * vazio, e toda sessão real seria recusada com `CanalDoYoutubeAusente`.
 *
 * ─── De onde vem o id, e por que NÃO de uma chamada nova ────────────────────
 *
 * A conta já vem do provedor no ato de conectar (`listSocialAccounts`), e o
 * provedor devolve `platformUserId` — "o id da conta na plataforma, como a
 * plataforma reporta ao provedor, estável entre reconexões"
 * (docs.zernio.com/accounts/list-accounts). Para o YouTube esse id é o do
 * CANAL (`UC…`), que é exatamente o `snippet.channelId` que a leitura compara.
 *
 * Então a identidade é DERIVADA do dado que já está na mão: nenhuma chamada a
 * mais ao provedor, nenhuma à YouTube Data API, e nenhuma segunda fonte.
 *
 * ─── Por que a forma do id é CONFERIDA aqui ─────────────────────────────────
 *
 * O modo de falha de um id errado é o pior possível: o filtro de conta de
 * `normalizarThread` descarta TODA thread, a leitura devolve lista vazia, e o
 * agente conclui que o vídeo não tem comentário. Um vazio silencioso não tem
 * como ser diagnosticado por quem opera. Recusando a conexão com frase que diz
 * o que fazer, o defeito aparece no ato em que a pessoa conecta.
 */
import { SocialError, type SocialAccount } from "../client";

/** O id de um canal do YouTube: `UC` + 22 caracteres de `[A-Za-z0-9_-]`. */
const ID_DE_CANAL = /^UC[A-Za-z0-9_-]{22}$/;

/** A chave do metadata da sessão — a MESMA que `carregarCanalDoYoutube` lê. */
export const CHAVE_DO_CANAL = "youtube_channel_id";

/** O que a conta do provedor precisa ter para virar identidade de canal. */
type ContaComIdentidade = Pick<SocialAccount, "platform" | "platformUserId">;

/**
 * O metadata que a identidade acrescenta à sessão do canal.
 *
 * Rede que não é o YouTube devolve `{}`: a chave não é escrita em sessão de
 * outra rede (seria um campo morto que a leitura ignoraria, mas que faria a
 * próxima pessoa achar que a sessão é de vídeo).
 *
 * YouTube sem id do canal, ou com id fora da forma, LANÇA `SocialError` (422):
 * a conexão não cria sessão pela metade — uma sessão sem identidade é
 * precisamente a que a leitura recusa depois, longe de quem podia corrigir.
 */
export function identidadeDoCanalSocial(conta: ContaComIdentidade): Record<string, string> {
  if (conta.platform !== "youtube") return {};
  const canalId = conta.platformUserId?.trim() ?? "";
  if (!ID_DE_CANAL.test(canalId))
    throw new SocialError(
      "O provedor não devolveu o id do canal do YouTube desta conta (esperado um id começando com UC). Reconecte a conta em Redes sociais e tente de novo.",
      422,
    );
  return { [CHAVE_DO_CANAL]: canalId };
}
