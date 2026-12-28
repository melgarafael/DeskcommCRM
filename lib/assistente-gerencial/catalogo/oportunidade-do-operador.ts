import "server-only";
import { consultarDocumentoDaProposta, type ModelosConsultados } from "./modelo-da-proposta";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireRole } from "@/lib/auth/require-role";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { montarRevisao } from "./plano";
import { consultarCampos, proporCampo, type DocumentoConsultado } from "./documento-do-operador";
import {
  lerFichaComercial,
  proporDiagnostico,
  type AlvoDiagnostico,
} from "./diagnostico-comercial";
import { localizarNegocio } from "./rotina-do-negocio";
import { contatoComercial } from "./venda-do-operador";
import type { Referencia } from "../investigar";
import type {
  ajusteDocumento,
  ajusteDiagnostico,
  consultaOportunidade,
} from "./oportunidade-schema";

export function fontesDaOportunidade() {
  return {
    modelos: new Map() as ModelosConsultados,
    documentos: new Map<string, DocumentoConsultado>(),
    contatos: new Map<string, AlvoDiagnostico>(),
  };
}
export type FontesDaOportunidade = ReturnType<typeof fontesDaOportunidade>;
const negado = "Sem permissão para esta operação.";
export async function consultarOportunidade(
  c: ContextoPlano,
  q: z.infer<typeof consultaOportunidade>["consulta"],
  telas: readonly string[],
  fontes: FontesDaOportunidade,
  link: (r: Referencia) => void,
) {
  const ctx = { organizationId: c.org, supabase: c.db };
  if (q.fonte === "modelos") {
    if (!telas.includes("/app/proposals")) throw new Impedimento(negado);
    await acesso(c, "crm_proposals");
    const { consultarModeloDeProposta } = await import("@/lib/mcp/tools/propostas");
    const resultado = await consultarModeloDeProposta(
      q.slug ? { template_slug: q.slug } : {},
      ctx,
      createAdminClient(),
    );
    link({ nome: "Propostas", href: "/app/proposals" });
    if ("error" in resultado) return resultado;
    // As orientações do agente de atendimento não regem a conversa do operador.
    return {
      modelos: resultado.modelos,
      ...(q.slug && { documento: await consultarDocumentoDaProposta(c, q.slug, fontes.modelos) }),
      categorias: resultado.categorias,
      campos_do_modelo: "campos_do_modelo" in resultado ? resultado.campos_do_modelo : undefined,
    };
  }
  if (!telas.includes("/app/contacts") || (q.negocio && !telas.includes("/app/kanban")))
    throw new Impedimento(negado);
  if (q.fonte === "campos") return consultarCampos(c, q, fontes.documentos, link);
  if (q.fonte === "site") {
    if (!telas.includes("/app/prospecting")) throw new Impedimento(negado);
    const auth = await requireRole("admin", { requestId: c.requestId, resource: "prospecting" });
    if (!auth.ok || auth.user.id !== c.usuario || auth.org.orgId !== c.org)
      throw new Impedimento(negado);
  }
  const id = q.negocio
    ? (await localizarNegocio(c, { negocio: q.negocio, pessoa: q.pessoa, regra: null })).contact_id
    : await contatoComercial(c, q.pessoa);
  link({ nome: q.pessoa, href: "/app/contacts/" + id });
  if (q.fonte === "site") {
    const { consultarSiteDoContato } = await import("@/lib/mcp/tools/prospeccao-site");
    link({ nome: "Prospecção", href: "/app/prospecting" });
    // Prospecção é exclusiva do serviço (0369). Só após o guard de admin e a
    // resolução do contato comercial pela sessão, com a organização da sessão.
    const analise = await consultarSiteDoContato({
      organizationId: c.org,
      supabase: createAdminClient(),
      contatoDoTurno: id,
    });
    if (!analise.disponivel) return analise;
    // Não repassar texto de terceiros ou endereços para a conversa.
    return {
      disponivel: true,
      tipo_do_site: analise.tipo_do_site,
      problemas: analise.problemas,
      verificado_em: analise.verificado_em,
      provisoria: analise.provisoria,
      orientacao: analise.orientacao,
      checklist: analise.checklist,
      estrategia: analise.estrategia_de_abordagem,
    };
  }
  const f = await lerFichaComercial(c, id);
  const referencia = randomUUID();
  fontes.contatos.set(referencia, f.alvo);
  return { referencia, pessoa: f.alvo.nome, diagnostico: f.antes };
}
export async function proporOportunidade(
  c: ContextoPlano,
  q: z.infer<typeof ajusteDocumento> | z.infer<typeof ajusteDiagnostico>,
  fontes?: FontesDaOportunidade,
) {
  const p =
    q.tipo === "sugerir_campo"
      ? await proporCampo(c, q, fontes?.documentos.get(q.referencia))
      : await proporDiagnostico(c, q, fontes?.contatos.get(q.referencia));
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
