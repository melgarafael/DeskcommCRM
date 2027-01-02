"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { concluirCompraDireta } from "@/lib/cobranca/compra-direta";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const entrada = z.object({ checkout_id: z.string().uuid(), fuso: z.string().max(64).nullish() });

export type EstadoDaCompra =
  | { estado: "pendente" | "encerrada" | "nao_encontrada" | "falhou" | "tentativas" }
  | { estado: "pronta"; email: string; conta_nova: boolean; email_enviado: boolean | null }
  | { estado: "email_ja_tem_conta"; email: string };

/** Só o começo do endereço: a página é pública, e o id do checkout está na URL. */
const mascarar = (email: string) => email.replace(/^(.{1,2})[^@]*/, "$1***");

/** A volta do checkout. Sem sessão: a prova é o pagamento, relido no provedor. */
export async function concluirCompra(input: z.input<typeof entrada>): Promise<EstadoDaCompra> {
  const lido = entrada.safeParse(input);
  if (!lido.success) return { estado: "nao_encontrada" };
  const hdrs = await headers();
  if (!(await checkRateLimit(`compra-volta:${ipDoCliente(hdrs) ?? "sem-proxy"}`, 60, 60)).allowed) return { estado: "tentativas" };
  try {
    const r = await concluirCompraDireta(createAdminClient(), {
      checkoutRef: lido.data.checkout_id,
      fuso: lido.data.fuso ?? null,
      requestId: hdrs.get("x-request-id") ?? undefined,
    });
    if (r.tipo === "pronta") return { estado: "pronta", email: mascarar(r.email), conta_nova: r.contaNova, email_enviado: r.emailEnviado };
    if (r.tipo === "email_ja_tem_conta") return { estado: "email_ja_tem_conta", email: mascarar(r.email) };
    return { estado: r.tipo };
  } catch (e) {
    logger.error("cobranca.compra_direta.nao_concluida", { erro: e instanceof Error ? e.message.slice(0, 200) : "desconhecido" });
    return { estado: "falhou" };
  }
}
