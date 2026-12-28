import "server-only";
import { z } from "zod";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { createClient } from "@/lib/supabase/server";
import { validarModelo } from "@/lib/propostas/modelos/validar-modelo";
import { secaoSchema, secoesParaGravar } from "@/lib/propostas/modelos/gravacao";
import { base, validar, requisicaoInterna as req, type Acao } from "./internas-base";
import type { Sessao } from "./acesso";
import type { PassoNativo } from "./operacoes-schema";

type Revisao = Acao<"alterar_secao_proposta">;
const modelo = z.object({
  id: z.uuid(),
  nome: z.string(),
  slug: z.string().regex(/^[a-z0-9_-]+$/),
  version: z.number().int(),
  descricao: z.string().nullable(),
  sections: z.array(
    secaoSchema.extend({ title_es: z.null().optional(), body_es: z.null().optional() }).strict(),
  ),
  section_order: z.array(z.string()),
  mostrar_itens: z.boolean(),
  mostrar_condicoes: z.boolean(),
});
async function atual(c: Sessao, q: Revisao) {
  const db = await createClient();
  const { data } = await db
    .from("proposal_templates")
    .select("id,nome,slug,version,descricao,sections,section_order,mostrar_itens,mostrar_condicoes")
    .eq("organization_id", c.org)
    .eq("is_active", true)
    .eq("nome", q.nome)
    .limit(2)
    .throwOnError();
  const a = modelo.safeParse(data[0]);
  validar(
    a.success && data.length === 1,
    "Escolha um modelo ativo da empresa sem homônimos. Use o editor para modelos com traduções.",
  );
  return a.data;
}
function assinatura(a: z.infer<typeof modelo>) {
  return hashDoCorpo({ ...a, version: undefined, sections: secoesParaGravar(a.sections) });
}
export async function novaSecao(c: Sessao, q: Revisao) {
  const a = await atual(c, q);
  const secoes = a.sections.filter((s) => s.title === q.secao);
  validar(
    secoes.length === 1 && secoes[0]?.body !== q.texto,
    "Indique uma única seção existente e um novo texto.",
  );
  const sections = a.sections.map((s) => ({
    ...secaoSchema.parse(s),
    body: s.title === q.secao ? q.texto : s.body,
  }));
  validar(
    !validarModelo({
      nome: a.nome,
      descricao: a.descricao,
      sectionOrder: a.section_order,
      sections: sections.map((s) => ({ ...s, titleEs: null, bodyEs: null })),
    }).length,
    "Confira o texto e as variáveis da seção.",
  );
  return {
    ...base(a.id, a),
    valor_anterior: String(a.version),
    resultado_esperado: assinatura({ ...a, sections }),
    a,
    sections,
  };
}
export async function salvarSecao(c: Sessao, q: Revisao, p: PassoNativo) {
  const { PATCH } = await import("@/app/api/v1/settings/proposal-templates/[slug]/route");
  const { a, sections, base: antes } = await novaSecao(c, q);
  validar(antes === p.base && a.id === p.alvo);
  const r = await PATCH(
    req(
      c,
      "settings/proposal-templates/" + a.slug,
      {
        nome: a.nome,
        descricao: a.descricao,
        sections,
        section_order: a.section_order,
        mostrar_itens: a.mostrar_itens,
        mostrar_condicoes: a.mostrar_condicoes,
      },
      "PATCH",
    ),
    { params: Promise.resolve({ slug: a.slug }) },
  );
  validar(r.ok);
  return a.id;
}
export async function conferirSecao(c: Sessao, q: Revisao, p: PassoNativo, id: string) {
  const a = await atual(c, q);
  validar(
    a.id === p.alvo &&
      id === p.alvo &&
      a.version > Number(p.valor_anterior) &&
      assinatura(a) === p.resultado_esperado,
  );
  return { id, versao: a.version, assinatura: p.resultado_esperado };
}
