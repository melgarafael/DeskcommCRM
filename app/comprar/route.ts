import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { abrirCompraDireta, CAMINHO_DA_VOLTA_DA_COMPRA, rastroDoAnuncio } from "@/lib/cobranca/compra-direta";
import { ErroDoProvedor } from "@/lib/cobranca/provedores/contrato";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const POR_MINUTO = 10;

/**
 * O link do botão "Teste grátis" do site do revendedor: abre o checkout do plano e
 * redireciona. `?plano=<id>` escolhe um plano oferecido; sem ele, o do cadastro.
 * `?fbc=…&fbp=…` leva o clique do anúncio da Meta até o provedor.
 * Público e sem sessão. O efeito é uma sessão de checkout no provedor, que expira
 * sozinha; conta e empresa só nascem com o pagamento (`lib/cobranca/compra-direta.ts`).
 */
export async function GET(req: NextRequest) {
  const parar = (motivo: "indisponivel" | "tentativas") => ir(`${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${CAMINHO_DA_VOLTA_DA_COMPRA}?motivo=${motivo}`);
  const ip = ipDoCliente(req.headers);
  if (!(await checkRateLimit(`comprar:${ip ?? "sem-proxy"}`, POR_MINUTO, 60)).allowed) return parar("tentativas");

  const pedido = req.nextUrl.searchParams.get("plano");
  if (pedido !== null && !z.string().uuid().safeParse(pedido).success) return parar("indisponivel");
  try {
    const url = await abrirCompraDireta(createAdminClient(), {
      plano: pedido,
      idioma: parseAcceptLanguage(req.headers.get("accept-language")),
      ip,
      rastro: rastroDoAnuncio(req.nextUrl.searchParams, req.headers.get("user-agent")),
    });
    return url === null ? parar("indisponivel") : ir(url);
  } catch (e) {
    logger.error("cobranca.compra_direta.checkout_nao_abriu", {
      erro: e instanceof ErroDoProvedor ? e.codigo : e instanceof Error ? e.name : "desconhecido",
    });
    return parar("indisponivel");
  }
}

function ir(url: string) {
  return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
