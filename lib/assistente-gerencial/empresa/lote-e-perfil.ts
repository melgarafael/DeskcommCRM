import "server-only";
import { z } from "zod";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { semDisparo } from "../catalogo/preparar-plano";
import { base, validar, requisicaoInterna as req, type Acao } from "./internas-base";
import type { Sessao } from "./acesso";
import type { PassoNativo } from "./operacoes-schema";

type Lote = Acao<"etiqueta_em_lote">;
export async function perfil(c: Sessao) {
  const db = await createClient();
  const { data, error } = await db.auth.getUser();
  validar(!error && data.user?.id === c.usuario);
  return { idioma: data.user.user_metadata?.locale ?? null };
}
export async function prepararIdioma(c: Sessao, q: Acao<"meu_idioma">) {
  const a = await perfil(c);
  validar(a.idioma !== q.idioma, "Você já escolheu esse idioma.");
  validar(
    IDIOMAS.some((i) => i === q.idioma),
    "Escolha um idioma disponível no perfil.",
  );
  return base(c.usuario, a);
}
export async function salvarIdioma(c: Sessao, q: Acao<"meu_idioma">) {
  const { trocarIdioma } = await import("@/app/actions/settings/trocarIdioma");
  const idioma = IDIOMAS.find((i) => i === q.idioma);
  validar(idioma);
  validar((await trocarIdioma(idioma)).ok);
  return c.usuario;
}
async function fichas(c: Sessao, q: Lote) {
  const db = await createClient();
  const { data } = await db
    .from("contacts")
    .select("id,name,tags,updated_at")
    .eq("organization_id", c.org)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .eq("is_blocked", false)
    .in("name", q.contatos)
    .limit(q.contatos.length + 1)
    .throwOnError();
  const l = z
    .array(
      z.object({
        name: z.string(),
        id: z.uuid(),
        tags: z.array(z.string()).nullable(),
        updated_at: z.string(),
      }),
    )
    .parse(data);
  validar(
    l.length === q.contatos.length &&
      q.contatos.every((nome) => l.filter((x) => x.name === nome).length === 1),
    "Confira contatos ausentes ou com nomes repetidos antes de revisar o lote.",
  );
  return l.sort((a, b) => a.id.localeCompare(b.id));
}
export async function prepararEtiquetagem(c: Sessao, q: Lote) {
  const db = await createClient();
  await semDisparo(
    { ...c, db },
    ["contact.updated", "contact.tag_added", "contact.tag_removed"],
    ["contact_tag_added"],
  );
  const tag = normalizarTag(q.etiqueta);
  validar(tag && tag === q.etiqueta, "Use a etiqueta normalizada em letras minúsculas.");
  const linhas = await fichas(c, q);
  const pendentes: typeof linhas = [];
  const resultado = linhas.map((x) => {
    const tags = normalizarTags(x.tags ?? []);
    if (tags.includes(tag) !== (q.operacao === "remover")) return { id: x.id, tags: tags.sort() };
    pendentes.push(x);
    return {
      id: x.id,
      tags: (q.operacao === "remover" ? tags.filter((t) => t !== tag) : [...tags, tag]).sort(),
    };
  });
  validar(pendentes.length > 0, "Todas as fichas já têm o resultado solicitado.");
  validar(
    q.retomar ? pendentes.length < linhas.length : pendentes.length === linhas.length,
    "Confira as etiquetas. Para retomar um lote parcial, peça nova revisão com a lista completa.",
  );
  return {
    ...base(c.org, linhas),
    ...(q.retomar ? { afetadas: pendentes.map((x) => x.name) } : {}),
    resultado_esperado: hashDoCorpo(resultado),
    ids: pendentes.map((l) => l.id),
  };
}
export async function salvarEtiquetagem(c: Sessao, q: Lote, p: PassoNativo) {
  const { POST } = await import("@/app/api/v1/contacts/bulk/route");
  const l = await prepararEtiquetagem(c, q);
  validar(l.base === p.base && l.resultado_esperado === p.resultado_esperado);
  const r = await POST(
    req(c, "contacts/bulk", {
      action: "tag",
      ids: l.ids,
      op: q.operacao === "remover" ? "remove" : "add",
      tag: q.etiqueta,
    }),
  );
  validar(r.ok);
  const { data } = await r.json();
  validar(
    data?.feitos === l.ids.length && data.recusados === 0,
    "Algumas fichas podem ter sido atualizadas. Confira as etiquetas antes de repetir.",
  );
  return p.id;
}
export async function conferirEtiquetagem(c: Sessao, q: Lote, p: PassoNativo, id: string) {
  const linhas = await fichas(c, q);
  const resultado = linhas.map((x) => ({ id: x.id, tags: normalizarTags(x.tags ?? []).sort() }));
  validar(id === p.id && hashDoCorpo(resultado) === p.resultado_esperado);
  return resultado;
}
