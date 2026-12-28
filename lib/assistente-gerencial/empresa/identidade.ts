import "server-only";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { marcaDaOrganizacaoSchema } from "@/lib/schemas/settings";
import { normalizarHex } from "@/lib/branding/rampa";
import { Impedimento, mudou } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";
import { z } from "zod";
type Marca = Extract<TarefaNativa, { acao: "ajustar_marca" }>;
export async function marcaAtual(c: Sessao) {
  const db = await createClient();
  const { data } = await db
    .from("organizations")
    .select("settings")
    .eq("id", c.org)
    .single()
    .throwOnError();
  const { branding } = z
    .object({ branding: z.record(z.string(), z.unknown()).nullish() })
    .parse(data.settings);
  const atual = marcaDaOrganizacaoSchema.parse({
    app_name: null,
    accent_hex: null,
    accent_dark_hex: null,
    email_from_name: null,
    email_reply_to: null,
    ...branding,
  });
  return { atual, base: hashDoCorpo(branding ?? {}) };
}
export function novaMarca(atual: Awaited<ReturnType<typeof marcaAtual>>["atual"], q: Marca) {
  const valor = q.campo === "app_name" || !q.valor ? q.valor : normalizarHex(q.valor);
  return marcaDaOrganizacaoSchema.parse({ ...atual, [q.campo]: valor });
}
export async function salvarMarca(c: Sessao, q: Marca, base: string) {
  const { updateMarcaDaOrganizacao } =
    await import("@/app/actions/settings/updateMarcaDaOrganizacao");
  const dados = await marcaAtual(c);
  if (dados.base !== base) throw new Impedimento(mudou);
  const r = await updateMarcaDaOrganizacao(novaMarca(dados.atual, q));
  if (!r.ok) throw new Impedimento("Confira a marca e as permissões na tela da empresa.");
  return c.org;
}
