import "server-only";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { validar } from "./internas-base";
import type { Sessao } from "./acesso";

// Venda manual, origem da ficha e origem do negócio são registros independentes.
export async function conciliarOrigem(c: Sessao, titulo?: string) {
  if (!titulo) return { pedir_titulo: true };
  for (const resource of ["crm_leads", "vendas", "contacts"] as const) {
    const a = await requireRole("manager", { resource, requestId: c.requestId });
    validar(a.ok && a.org.orgId === c.org && a.user.id === c.usuario);
  }
  const db = await createClient();
  const { data } = await db
    .from("crm_leads")
    .select("id,source,contacts!inner(id,source)")
    .eq("organization_id", c.org)
    .eq("contacts.organization_id", c.org)
    .eq("contacts.is_personal", false)
    .eq("contacts.is_anonymized", false)
    .is("contacts.is_merged_into", null)
    .eq("title", titulo)
    .limit(2)
    .throwOnError();
  const n = data[0];
  if (!n || data.length !== 1) return { pedir_titulo_unico: true };
  const a = Array.isArray(n.contacts) ? n.contacts[0] : n.contacts;
  validar(a);
  const r = await db
    .from("vendas_registradas")
    .select("valor_cents,currency,contact_id", { count: "exact" })
    .eq("organization_id", c.org)
    .eq("lead_id", n.id)
    .limit(501)
    .throwOnError();
  validar(r.count !== null && r.count <= 500 && r.count === r.data.length);
  const orig = (s: unknown) =>
    typeof s === "string" && /^[\p{L}\p{N}_ -]{1,50}$/u.test(s) ? s : null;
  const negocio = orig(n.source),
    contato = orig(a.source);
  const somas = new Map<string, number>();
  for (const v of r.data) {
    const soma = (somas.get(v.currency) ?? 0) + Number(v.valor_cents);
    validar(Number.isSafeInteger(soma));
    somas.set(v.currency, soma);
  }
  return {
    origem_negocio: negocio,
    origem_contato: contato,
    origens_diferentes: negocio && contato ? negocio !== contato : null,
    vendas_vinculadas: r.count,
    com_outro_contato: r.data.filter((v) => v.contact_id && v.contact_id !== a.id).length,
    totais: Array.from(somas, ([moeda, centavos]) => ({ moeda, centavos })),
    limite:
      "A venda não armazena origem própria. Não atribua crédito a campanha nem altere a origem com base apenas na ficha.",
  };
}
