/**
 * GET /api/v1/system/versao-em-execucao — a versão do código que o servidor roda AGORA.
 *
 * A aba aberta compara com a versão com que carregou e avisa quando mudou
 * (`components/app/FaixaDeVersaoNova.tsx`, ADR-0006 D7). Por isso é uma rota à
 * parte de `/system/version`: aquela abre o banco e entrega o estado da
 * atualização só ao dono do servidor; esta responde a qualquer sessão, com o
 * dado que já está dentro da imagem.
 *
 * Exige sessão (não é pública), mas só a sessão: confere o JWT com
 * `auth.getUser()` pelo cache curto de sessão do projeto (`validarIdentidade`,
 * #3696/#4326, a mesma chave do `proxy.ts`), então uma sessão já conferida na
 * janela não volta ao serviço de autenticação. Não carrega perfil, empresa nem
 * papel, como `loadAuthUser` faria. Roda a cada 5 minutos por aba
 * aberta, então o custo por chamada importa. Nunca fica em cache: uma resposta
 * guardada seria justamente a versão velha que a pergunta quer descobrir. Sem
 * cookie de sessão, quem responde 401 é o `proxy.ts`, antes desta rota; o 401
 * daqui cobre o JWT recusado e também sai sem cache, para não sobrar recusa
 * velha depois do login.
 */
import { randomUUID } from "node:crypto";

import { cookies } from "next/headers";

import { fail, ok } from "@/lib/api/wrappers";
import { validarIdentidade } from "@/lib/supabase/identidade-validada";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "private, no-store" } as const;

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await validarIdentidade(() => supabase.auth.getUser(), (await cookies()).getAll());
  if (error || !user) {
    return fail("unauthenticated", "Faça login para continuar.", 401, {
      requestId,
      headers: SEM_CACHE,
    });
  }
  return ok(
    { version: process.env.APP_VERSION || "desconhecido" },
    { requestId, headers: SEM_CACHE },
  );
}
