import "server-only";
import {
  criarSessaoPkce,
  gerarNonceSiwc,
  CLIENTE_DINAMICO_SIWC,
} from "@/lib/ai/pontos/pkce-da-assinatura";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { marcaDaSaida } from "@/lib/branding/saida";
import { lerLoginCodex } from "@/lib/ai/credenciais/login-codex";
import { lerOuCriarHostIdSiwc } from "@/lib/ai/credenciais/host-siwc";
import { emitirEstado } from "@/lib/agenda/google/estado";
import { env } from "@/lib/env";

export async function sessaoDeLogin(orgId: string, userId: string) {
  // O par PKCE DESTA renderização: o link mostrado e o verifier do campo de
  // colagem nascem juntos — e só JUNTOS valem: o `code` que o navegador deixa
  // não troca sem o verifier. Nenhum dos dois circula sozinho (o `code` só
  // existe no navegador de quem conecta, e a troca acontece no servidor), mas
  // isso não faz do verifier um valor público: é segredo de uso ÚNICO, que
  // existe para esta conexão e morre com ela. Não é chave da OpenAI — quem
  // tiver os dois, porém, troca o `code` por tokens.
  //
  // O `state` é ASSINADO com a empresa e a pessoa (o mesmo `emitirEstado` da
  // agenda do Google): a action só troca o código cujo retorno traz este
  // `state`. Sem segredo utilizável o painel não aparece — um login que
  // ninguém consegue conferir não deve ser oferecido.
  let sessaoPkce: ReturnType<typeof criarSessaoPkce> | null = null;
  let siwcAutorizado = false;
  try {
    const admin = createAdminClient();
    const [hostId, tokens] = await Promise.all([
      lerOuCriarHostIdSiwc(admin),
      lerLoginCodex({ admin, orgId: orgId }),
    ]);
    siwcAutorizado = tokens !== null;
    if (!hostId) throw new Error("host_siwc_nao_persistido");
    const clientId = tokens?.client_id;
    const nonce = gerarNonceSiwc();
    // O nome que o consentimento da OpenAI vai SUGERIR no campo "Nome"
    // (#5343): a marca desta empresa/instalação, resolvida pelo mesmo caminho
    // que o resto do produto usa (banco → `.env` → padrão). Quem conecta é a
    // empresa, com a própria conta, e quem lê a tela da OpenAI é o cliente
    // dela — com o nome fixo do produto, uma instalação renomeada em
    // `/admin/marca` entregava a marca de outra empresa ali. `marcaDaSaida`
    // nunca lança: banco fora do ar cai no padrão, e o campo continua
    // editável na tela da OpenAI.
    const marca = await marcaDaSaida(orgId);
    sessaoPkce = criarSessaoPkce(
      emitirEstado(
        {
          organizationId: orgId,
          userId,
          authSessionId: clientId ?? CLIENTE_DINAMICO_SIWC,
        },
        { segredo: env.INTERNAL_SECRET, agora: new Date(), nonce },
      ),
      {
        nonce,
        ...(clientId ? { clientId } : {}),
        extAgentHostId: hostId,
        nomeDoAgente: marca.nome,
      },
    );
  } catch (err) {
    logger.warn("[ai/credentials] login SIWC indisponível (state/host do servidor)", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return { sessaoPkce, siwcAutorizado };
}
