import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  autoriaDoUsuario,
  CAMPOS_DO_AGENTE,
  CHAVES_DO_DIAGNOSTICO,
  gravacaoDoAgente,
  lerDiagnostico,
  type EntradaDoAgente,
} from "@/lib/contacts/diagnostico-do-contato";
import { defsDoPadraoDoFunil } from "@/lib/leads/padrao-do-campo";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { contactPatchSchema } from "@/lib/schemas/contacts";
import { reciboDaOperacao } from "../recibo-do-operador";
import { acesso, Impedimento, mudou, semDisparo, type ContextoPlano } from "./preparar-plano";
import {
  passoDiagnostico,
  type ajusteDiagnostico,
  type PassoDiagnostico,
} from "./oportunidade-schema";

export type AlvoDiagnostico = { id: string; versao: string; nome: string };
const objeto = z.record(z.string(), z.unknown());
export async function lerFichaComercial(c: ContextoPlano, id: string) {
  await acesso(c, "contacts");
  const { data } = await c.db
    .from("contacts")
    .select("id,name,display_name,custom_fields,updated_at")
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .maybeSingle()
    .throwOnError();
  if (!data?.name) throw new Impedimento(mudou);
  const campos = objeto.safeParse(data.custom_fields ?? {});
  if (!campos.success) throw new Impedimento("Confira os campos na ficha do contato.");
  await acesso(c, "pipelines");
  const { data: funis } = await c.db
    .from("crm_pipelines")
    .select("settings")
    .eq("organization_id", c.org)
    .throwOnError();
  const reservados = funis.flatMap((f) =>
    defsDoPadraoDoFunil(f.settings, "contato").map((d) => d.key),
  );
  const d = lerDiagnostico(campos.data);
  const ler = (k: (typeof CAMPOS_DO_AGENTE)[number]) =>
    reservados.includes(CHAVES_DO_DIAGNOSTICO[k]) ? null : (d[k] ?? null);
  return {
    alvo: { id, nome: data.name, versao: data.updated_at },
    apelido: data.display_name,
    campos: campos.data,
    reservados,
    antes: {
      segmento: ler("segmento"),
      cnpj: ler("cnpj"),
      resumo: ler("resumo"),
      oferta: ler("oferta"),
    },
  };
}
function aplicar(
  f: Awaited<ReturnType<typeof lerFichaComercial>>,
  entrada: EntradaDoAgente,
  usuario: string,
) {
  // Antes de assinar a edição confirmada, proteger textos já assinados pela equipe.
  const verifica = gravacaoDoAgente(f.campos, entrada, null, f.reservados);
  if (!verifica.ok || verifica.preservados.length)
    throw new Impedimento("Confira os valores e preserve os campos da equipe ou do funil.");
  const edicao = gravacaoDoAgente(f.campos, entrada, autoriaDoUsuario(usuario), f.reservados);
  if (
    !edicao.ok ||
    edicao.preservados.length ||
    Object.keys(edicao.campos).some((k) => f.reservados.includes(k))
  )
    throw new Impedimento(mudou);
  const depois = { ...f.antes };
  for (const k of edicao.gravados) depois[k] = edicao.campos[CHAVES_DO_DIAGNOSTICO[k]]!;
  if (CAMPOS_DO_AGENTE.every((k) => depois[k] === f.antes[k]))
    throw new Impedimento("O diagnóstico já tem esses valores.");
  return {
    depois,
    patch: contactPatchSchema.parse({ custom_fields: { ...f.campos, ...edicao.campos } }),
  };
}
export async function proporDiagnostico(
  c: ContextoPlano,
  q: z.infer<typeof ajusteDiagnostico>,
  alvo?: AlvoDiagnostico,
) {
  if (!alvo) throw new Impedimento("Consulte o diagnóstico do contato nesta resposta.");
  const f = await lerFichaComercial(c, alvo.id);
  if (f.alvo.versao !== alvo.versao || f.alvo.nome !== alvo.nome) throw new Impedimento(mudou);
  const entrada: EntradaDoAgente = {};
  for (const k of CAMPOS_DO_AGENTE) if (q.alteracoes[k] !== null) entrada[k] = q.alteracoes[k];
  const { depois } = aplicar(f, entrada, c.usuario);
  await semDisparo(c, ["contact.updated"]);
  return passoDiagnostico.parse({
    tipo: q.tipo,
    ...alvo,
    operacao: randomUUID(),
    antes: f.antes,
    depois,
  });
}
export async function revisarDiagnostico(c: ContextoPlano, p: PassoDiagnostico) {
  const f = await lerFichaComercial(c, p.id);
  if (
    f.alvo.versao !== p.versao ||
    f.alvo.nome !== p.nome ||
    CAMPOS_DO_AGENTE.some((k) => p.antes[k] !== f.antes[k])
  )
    throw new Impedimento(mudou);
  const entrada: EntradaDoAgente = {};
  for (const k of CAMPOS_DO_AGENTE)
    if (p.antes[k] !== p.depois[k] && p.depois[k] !== null) entrada[k] = p.depois[k];
  const { patch, depois } = aplicar(f, entrada, c.usuario);
  if (CAMPOS_DO_AGENTE.some((k) => depois[k] !== p.depois[k])) throw new Impedimento(mudou);
  await semDisparo(c, ["contact.updated"]);
  return { patch, apelido: f.apelido };
}
export async function gravarDiagnostico(
  c: ContextoPlano,
  p: PassoDiagnostico,
  antes: () => Promise<void>,
) {
  const { patch, apelido } = await revisarDiagnostico(c, p);
  const { patchContactHandler } = await import("@/app/api/v1/contacts/_handler");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  await patchContactHandler(
    c.db,
    { organization_id: c.org, actor: { type: "user", id: c.usuario }, requestId: p.operacao },
    p.id,
    patch,
    { versao: p.versao, antes: apelido },
  );
}
export async function conferirDiagnostico(c: ContextoPlano, p: PassoDiagnostico) {
  const f = await lerFichaComercial(c, p.id);
  if (
    f.alvo.versao === p.versao ||
    f.alvo.nome !== p.nome ||
    CAMPOS_DO_AGENTE.some((k) => p.depois[k] !== f.antes[k])
  )
    throw new Impedimento(mudou);
  return reciboDaOperacao(c, p.operacao, "contact", "contact.updated", p.id);
}
