/**
 * GET /api/v1/system/recados — o painel do canal de recados para a tela
 * (desenho: C12): as chaves, a estreia, a faixa escolhida pelo servidor, a
 * situação da última busca e os recados visíveis.
 *
 * Pode buscar o arquivo (no máximo 5 s de espera), e só quando a estreia e as
 * chaves deixam — quem decide é `lerPainelDosRecados`. Não audita: é leitura. Os
 * efeitos que ela pode causar (`recados.recebidos`, `recados.recusados`) auditam
 * em `lib/recados/busca.ts`, quando acontecem.
 *
 * A leitura do estado que falha NÃO vira 500: o painel volta com tudo desligado e
 * `estado.situacao: "erro_interno"`, que a tela explica.
 */
import type { NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { lerPainelDosRecados } from "@/lib/recados/painel";

import { acessoAosRecados, requestIdDe } from "./_acesso";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const acesso = await acessoAosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  return ok(await lerPainelDosRecados(), {
    requestId: acesso.requestId,
    headers: { "Cache-Control": "private, no-store" },
  });
}
