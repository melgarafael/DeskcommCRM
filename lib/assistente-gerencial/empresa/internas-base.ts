import "server-only";
import { z } from "zod";
import { NextRequest } from "next/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { createClient } from "@/lib/supabase/server";
import { Impedimento, mudou } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { Interna } from "./internas-schema";
export type Acao<A extends Interna["acao"]> = Extract<Interna, { acao: A }>;
export function validar(v: unknown, frase = mudou): asserts v {
  if (!v) throw new Impedimento(frase);
}
export function base(alvo: string, x: unknown) {
  return { alvo, anterior: null, base: hashDoCorpo(x) };
}
export function requisicaoInterna(c: Sessao, path: string, body: object, method = "POST") {
  return new NextRequest("http://localhost/api/v1/" + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Expected-Organization-Id": c.org },
    body: JSON.stringify(body),
  });
}
export async function recibo(r: Response) {
  validar(r.ok, "A operação não foi confirmada. Confira o registro antes de tentar novamente.");
  return z
    .object({
      data: z.object({
        id: z.uuid(),
        ja_estava: z.literal(false).optional(),
        ja_existia: z.literal(false).optional(),
      }),
    })
    .parse(await r.json()).data.id;
}
export async function contatoUnico(c: Sessao, nome: string) {
  const db = await createClient();
  const { data } = await db
    .from("contacts")
    .select("id")
    .eq("organization_id", c.org)
    .eq("name", nome)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .eq("is_blocked", false)
    .limit(2)
    .throwOnError();
  validar(
    data.length === 1 && data[0],
    "Confira o nome exato de um contato disponível sem homônimos.",
  );
  return data[0].id;
}
