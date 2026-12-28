import "server-only";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { contextoDaSessao, type Sessao } from "./acesso";
import { contatoUnico } from "./internas-base";
import { Impedimento } from "../preparar-plano";

const resumo = z.object({
  request_type: z.enum(["data_request", "redact"]),
  status: z.enum(["received", "processing", "completed", "failed", "pending_review", "refused"]),
  received_at: z.iso.datetime({ offset: true }),
  due_at: z.iso.datetime({ offset: true }),
  completed_at: z.iso.datetime({ offset: true }).nullable(),
});
export function resumirSolicitacoes(linhas: unknown[]) {
  return {
    estado: "consultado",
    area: "privacidade",
    escopo: "titular",
    mais_resultados: linhas.length > 5,
    pedidos: z.array(resumo).parse(linhas.slice(0, 5)),
    acoes: "somente_na_tela_protegida",
  } as const;
}

export async function consultarTitular(c: Sessao, nome: string, pedido: string) {
  const chave = (s: string) => s.normalize("NFC").toLowerCase();
  if (!chave(pedido).includes(chave(nome))) return { estado: "informe_nome_exato" } as const;
  const auth = await requireRole("admin", { requestId: c.requestId, resource: "lgpd_requests" });
  if (
    !auth.ok ||
    auth.org.orgId !== c.org ||
    auth.user.id !== c.usuario ||
    !(await contextoDaSessao(c, true)).telas.has("/app/lgpd/requests")
  )
    return { estado: "sem_acesso_ou_nao_encontrada" } as const;
  try {
    const id = await contatoUnico(c, nome);
    const db = await createClient();
    const { data } = await db
      .from("lgpd_requests")
      .select("request_type,status,received_at,due_at,completed_at")
      .eq("organization_id", c.org)
      .eq("contact_id", id)
      .eq("scope", "contact")
      .order("received_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(6)
      .throwOnError();
    return resumirSolicitacoes(data);
  } catch (err) {
    return {
      estado: err instanceof Impedimento ? "titular_nao_identificado" : "consulta_indisponivel",
    } as const;
  }
}
