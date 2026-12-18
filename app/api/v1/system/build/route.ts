/**
 * GET /api/v1/system/build — a versão do código que o servidor roda AGORA.
 *
 * A aba aberta compara com a versão com que carregou e avisa quando mudou
 * (`components/app/FaixaDeVersaoNova.tsx`, ADR-0006 D7). Por isso é uma rota à
 * parte de `/system/version`: aquela abre o banco e entrega o estado da
 * atualização só ao dono do servidor; esta não toca no banco e responde a
 * qualquer sessão, com o dado que já está dentro da imagem.
 *
 * Exige sessão (não é pública) e nunca fica em cache: uma resposta guardada
 * seria justamente a versão velha que a pergunta quer descobrir.
 */
import { fail, ok } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", "Faça login para continuar.", 401);
  return ok(
    { version: process.env.APP_VERSION || "desconhecido" },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
