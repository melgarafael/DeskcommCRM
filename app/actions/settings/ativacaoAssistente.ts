"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { readSupportContext } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import {
  CHAVE_ATIVACAO,
  POLITICAS_ASSISTENTE,
  lerPoliticaAssistente,
  type PoliticaAssistente,
} from "@/lib/instalacao/politica-assistente";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const entrada = z.strictObject({
  anterior: z.enum(POLITICAS_ASSISTENTE),
  politica: z.enum(POLITICAS_ASSISTENTE),
});

type Resultado =
  | { ok: true; politica: PoliticaAssistente }
  | { ok: false; error: "forbidden_scope" | "mfa_required" | "conflito" | "falha" };

export async function salvarAtivacaoAssistente(input: z.infer<typeof entrada>): Promise<Resultado> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return escrita;
  const dados = entrada.safeParse(input);
  if (!dados.success) return { ok: false, error: "falha" };
  if (await readSupportContext(await createClient()))
    return { ok: false, error: "forbidden_scope" };

  const db = createAdminClient();
  if (!(await moduloLigado(db, "studio"))) return { ok: false, error: "conflito" };
  const atual = await lerPoliticaAssistente(db);
  if (!atual) return { ok: false, error: "falha" };
  const { politica, anterior } = dados.data;
  if (atual.politica === politica) return { ok: true, politica };
  if (atual.politica !== anterior) return { ok: false, error: "conflito" };

  // Compare também na escrita. Duas primeiras gravações disputam a mesma chave única.
  const ator = escrita.ctx.user.id;
  const valores = { valor: politica, eh_segredo: false, semeado_do_env: false, updated_by: ator };
  const tabela = db.from("platform_config");
  const gravacao = atual.cadastrada
    ? tabela.update(valores).eq("chave", CHAVE_ATIVACAO).eq("valor", anterior)
    : tabela.insert({ chave: CHAVE_ATIVACAO, ...valores });
  const { data, error } = await gravacao.select("valor").maybeSingle();
  if (error && error.code !== "23505") return { ok: false, error: "falha" };
  if (error || !data) return { ok: false, error: "conflito" };

  const hdrs = await headers();
  await audit({
    actorUserId: ator,
    action: "platform.modulo_updated",
    resourceType: "platform_config",
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    metadata: { modulo: "studio", chave: CHAVE_ATIVACAO, de: anterior, para: politica },
  });
  revalidatePath("/admin/modulos");
  revalidatePath("/app", "layout");
  revalidatePath("/onboarding/funil");
  const salvo = await lerPoliticaAssistente(db);
  if (!salvo?.cadastrada) return { ok: false, error: "falha" };
  return salvo.politica === politica ? { ok: true, politica } : { ok: false, error: "conflito" };
}
