import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { situacaoDaRecusaDeOfertas } from "@/lib/lgpd/sem-interesse";
import { semDisparo } from "../catalogo/preparar-plano";
import { base, validar, requisicaoInterna as req, type Acao } from "./internas-base";
import type { Sessao } from "./acesso";
import type { PassoNativo } from "./operacoes-schema";
type Pedido = Acao<"unir_fichas" | "registrar_recusa_de_ofertas">;
const ficha = z.object({
  id: z.uuid(),
  name: z.string(),
  updated_at: z.string(),
  consent: z.record(z.string(), z.unknown()),
  is_merged_into: z.uuid().nullable(),
  tags: z.array(z.string()).nullable(),
  phone_number: z.string().nullable(),
  email: z.string().nullable(),
  cpf_hash: z.string().nullable(),
});
// O esquema antigo cria os três escopos com os campos nulos. Qualquer
// registro preenchido ou escopo desconhecido exige revisão na ficha.
const vazio = z.strictObject({ granted_at: z.null(), source: z.null(), version: z.null() });
const padrao = z.strictObject({ marketing: vazio, transactional: vazio, profiling: vazio });
export function semHistoricoDeConsentimento(valor: unknown) {
  return z.strictObject({}).safeParse(valor).success || padrao.safeParse(valor).success;
}
async function ler(c: Sessao, q: Pedido, apos = false) {
  const db = await createClient();
  const nomes = q.acao === "unir_fichas" ? [q.contato, q.duplicada] : [q.contato];
  const { data } = await db
    .from("contacts")
    .select("id,name,updated_at,consent,is_merged_into,tags,phone_number,email,cpf_hash")
    .eq("organization_id", c.org)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .eq("is_blocked", false)
    .in("name", nomes)
    .limit(nomes.length + 1)
    .throwOnError();
  const rows = ficha.array().parse(data);
  validar(
    rows.length === nomes.length && new Set(rows.map((r) => r.name)).size === nomes.length,
    "Confira os nomes, as duplicatas e o acesso às fichas.",
  );
  const a = rows.find((r) => r.name === q.contato);
  validar(a && !a.is_merged_into);
  const b = rows.find((r) => r.id !== a.id);
  if (q.acao === "unir_fichas") {
    validar(b && b.name === q.duplicada && b.is_merged_into === (apos ? a.id : null));
    validar(
      !b.cpf_hash &&
        !b.phone_number &&
        !b.email &&
        [a, b].every((x) => semHistoricoDeConsentimento(x.consent)),
      "Revise os identificadores e consentimentos das fichas na tela antes de juntar.",
    );
  } else {
    validar(
      situacaoDaRecusaDeOfertas(a.consent) === (apos ? "sem_interesse" : null),
      "Confira a recusa de ofertas que já consta na ficha.",
    );
  }
  return { a, b };
}
export async function prepararFichas(c: Sessao, q: Pedido) {
  await semDisparo(
    { ...c, db: await createClient() },
    ["contact.updated", "contact.merged", "lead.updated", "lead.lost"],
    ["contact_tag_added", "lead_lost"],
  );
  const { a, b } = await ler(c, q);
  return {
    ...base(a.id, [a, b ?? null]),
    ...(b ? { resultado_esperado: base(a.id, b.id).base } : {}),
  };
}
export async function salvarFichas(c: Sessao, q: Pedido, p: PassoNativo) {
  const { a, b } = await ler(c, q);
  validar(a.id === p.alvo && base(a.id, [a, b ?? null]).base === p.base);
  if (q.acao === "unir_fichas") {
    validar(b);
    const { POST } = await import("@/app/api/v1/contacts/merge/route");
    const r = await POST(
      req(c, "contacts/merge", { primary_contact_id: a.id, secondary_contact_ids: [b.id] }),
    );
    validar(r.ok);
    const info = z
      .object({
        data: z.object({
          contato_id: z.uuid(),
          contatos_mesclados: z.array(z.uuid()).length(1),
          nao_repontado: z.record(z.string(), z.unknown()),
        }),
      })
      .parse(await r.json()).data;
    validar(
      info.contato_id === a.id &&
        info.contatos_mesclados[0] === b.id &&
        Object.keys(info.nao_repontado).length === 0,
      "Confira as fichas e os vínculos que permaneceram no cadastro anterior antes de prosseguir.",
    );
  } else {
    const { POST } = await import("@/app/api/v1/contacts/[id]/sem-interesse/route");
    const r = await POST(req(c, "contacts/" + a.id + "/sem-interesse", {}), {
      params: Promise.resolve({ id: a.id }),
    });
    validar(r.ok && (await r.json()).data?.gravado === true);
  }
  return a.id;
}
export async function conferirFichas(c: Sessao, q: Pedido, p: PassoNativo, id: string) {
  const { a, b } = await ler(c, q, true);
  validar(a.id === id && p.alvo === id && (!b || p.resultado_esperado === base(a.id, b.id).base));
  return { id, unida: b?.id, recusa: situacaoDaRecusaDeOfertas(a.consent) };
}
