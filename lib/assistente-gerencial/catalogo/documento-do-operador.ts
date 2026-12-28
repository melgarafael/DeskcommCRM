import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { camposDoFunil, camposPreenchiveisPelaIa } from "@/lib/leads/campos-do-funil";
import { settingsDoFunil } from "@/lib/leads/campos-exigidos";
import {
  confereCampoLido,
  proporCamposDoNegocio,
} from "@/lib/leads/proposta-de-campos-por-documento";
import { acesso, Impedimento, mudou, unico, type ContextoPlano } from "./preparar-plano";
import { localizarNegocio } from "./rotina-do-negocio";
import { lerDocumento } from "./venda-do-operador";
import { passoDocumento, type ajusteDocumento, type PassoDocumento } from "./oportunidade-schema";
import type { Referencia } from "../investigar";

type Negocio = Awaited<ReturnType<typeof localizarNegocio>>;
export type DocumentoConsultado = { x: Negocio; anexo: string; arquivo: string; texto: string };
async function definicoes(c: ContextoPlano, x: Negocio) {
  await acesso(c, "pipelines");
  const settings = await settingsDoFunil(c.db, x.pipeline_id, c.org);
  if (!settings || typeof settings !== "object")
    throw new Impedimento("Confira os campos do funil na tela do negócio.");
  return camposPreenchiveisPelaIa(camposDoFunil(settings as Record<string, unknown>));
}
export async function consultarCampos(
  c: ContextoPlano,
  q: { negocio: string; pessoa: string | null; arquivo: string },
  mapa: Map<string, DocumentoConsultado>,
  fonte: (r: Referencia) => void,
) {
  const x = await localizarNegocio(c, { negocio: q.negocio, pessoa: q.pessoa, regra: null }, true);
  const defs = await definicoes(c, x);
  fonte({ nome: x.title, href: "/app/leads/" + x.id });
  if (!defs.length)
    throw new Impedimento(
      "Este funil não tem campos de negócio liberados para preenchimento pela IA.",
    );
  const doc = await lerDocumento(c, x, q.arquivo);
  if (!doc.texto_do_documento) throw new Impedimento("Não consegui extrair texto desse documento.");
  const referencia = randomUUID();
  mapa.set(referencia, { x, anexo: doc.id, arquivo: q.arquivo, texto: doc.texto_do_documento });
  return {
    referencia,
    arquivo: q.arquivo,
    texto: doc.texto_do_documento,
    truncado: doc.truncado,
    campos: defs.map((d) => ({
      campo: d.key,
      rotulo: d.label,
      tipo: d.type,
      opcoes: d.options?.map((o) => o.label),
    })),
  };
}

async function conferirFonte(
  c: ContextoPlano,
  x: Negocio,
  campo: string,
  valor: string,
  trecho: string,
) {
  const def = unico(
    (await definicoes(c, x)).filter((d) => d.key === campo),
    "Escolha um campo do negócio liberado para preenchimento pela IA.",
  );
  const veredito = confereCampoLido(def, valor);
  if (!veredito.ok)
    throw new Impedimento("O valor lido não atende ao tipo, às opções ou ao padrão do campo.");
  const { data } = await c.db
    .from("crm_leads")
    .select("custom_fields")
    .eq("organization_id", c.org)
    .eq("id", x.id)
    .eq("contact_id", x.contact_id)
    .eq("pipeline_id", x.pipeline_id)
    .eq("status", "open")
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  const atual = (data.custom_fields as Record<string, unknown> | null)?.[campo] ?? null;
  if (atual === veredito.valor || (typeof atual === "string" && atual.trim() === veredito.valor))
    throw new Impedimento("O campo já tem esse valor.");
  const { data: pendentes } = await c.db
    .from("lead_field_proposals")
    .select("expires_at")
    .eq("organization_id", c.org)
    .eq("lead_id", x.id)
    .eq("campo", campo)
    .eq("status", "pending")
    .limit(1)
    .throwOnError();
  if (pendentes.some((p) => Date.parse(p.expires_at) > Date.now()))
    throw new Impedimento("Este campo já aguarda revisão no negócio.");
  return { rotulo: def.label, atual, proposto: veredito.valor, trecho };
}

export async function proporCampo(
  c: ContextoPlano,
  q: z.infer<typeof ajusteDocumento>,
  fonte?: DocumentoConsultado,
) {
  if (!fonte || !fonte.texto.includes(q.trecho) || !q.trecho.includes(q.valor))
    throw new Impedimento(
      "Consulte o arquivo nesta resposta e use o valor e o trecho exatos do documento.",
    );
  const { x } = fonte;
  const valores = await conferirFonte(c, x, q.campo, q.valor, q.trecho);
  const p = passoDocumento.safeParse({
    tipo: q.tipo,
    id: randomUUID(),
    negocio: x.id,
    contatoId: x.contact_id,
    nome: x.title,
    pessoa: x.pessoa,
    funil: x.pipeline_id,
    anexo: fonte.anexo,
    arquivo: fonte.arquivo,
    campo: q.campo,
    valor: q.valor,
    ...valores,
  });
  if (!p.success) throw new Impedimento("Confira esse tipo de campo diretamente no negócio.");
  return p.data;
}

async function alvo(c: ContextoPlano, p: PassoDocumento) {
  const x = await localizarNegocio(c, { id: p.negocio }, true);
  if (
    x.contact_id !== p.contatoId ||
    x.pessoa !== p.pessoa ||
    x.title !== p.nome ||
    x.pipeline_id !== p.funil
  )
    throw new Impedimento(mudou);
  return x;
}
// Só se compartilha a extração dentro de uma conferência. A gravação sempre relê o anexo.
export type ArquivosDaRevisao = Map<string, Awaited<ReturnType<typeof lerDocumento>>>;
export async function revisarCampo(
  c: ContextoPlano,
  p: PassoDocumento,
  arquivos?: ArquivosDaRevisao,
) {
  const x = await alvo(c, p);
  const v = await conferirFonte(c, x, p.campo, p.valor, p.trecho);
  if (v.atual !== p.atual || v.proposto !== p.proposto || v.rotulo !== p.rotulo)
    throw new Impedimento(mudou);
  const chave = JSON.stringify([p.negocio, p.anexo, p.arquivo]);
  const doc = arquivos?.get(chave) ?? (await lerDocumento(c, x, p.arquivo));
  arquivos?.set(chave, doc);
  if (
    doc.id !== p.anexo ||
    !doc.texto_do_documento?.includes(p.trecho) ||
    !p.trecho.includes(p.valor)
  )
    throw new Impedimento(mudou);
}
export async function gravarCampo(c: ContextoPlano, p: PassoDocumento, antes: () => Promise<void>) {
  await revisarCampo(c, p);
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  const negocioId = p.negocio;
  const r = await proporCamposDoNegocio(c.db, {
    organizationId: c.org,
    leadId: negocioId,
    attachmentId: p.anexo,
    revisao: {
      id: p.id,
      anterior: p.atual,
      proposto: p.proposto,
      funil: p.funil,
      contato: p.contatoId,
    },
    campos: [{ campo: p.campo, valor: p.valor, trecho: p.trecho }],
  });
  if (r.criadas[0]?.id !== p.id)
    throw new Impedimento("Não consegui registrar a sugestão. Confira as revisões no negócio.");
  await audit({
    action: "lead.field_proposed",
    actorUserId: c.usuario,
    organizationId: c.org,
    resourceType: "crm_lead",
    resourceId: negocioId,
    requestId: c.requestId,
    metadata: {
      proposal_ids: [p.id],
      campos: [p.campo],
      attachment_id: p.anexo,
      origem: "documento",
    },
  });
}
export async function conferirCampo(c: ContextoPlano, p: PassoDocumento) {
  await alvo(c, p);
  const { data } = await c.db
    .from("lead_field_proposals")
    .select(
      "campo,valor_proposto,valor_anterior,trecho,attachment_id,proposed_at,expires_at,status",
    )
    .eq("organization_id", c.org)
    .eq("lead_id", p.negocio)
    .eq("id", p.id)
    .maybeSingle()
    .throwOnError();
  if (
    !data ||
    data.campo !== p.campo ||
    data.valor_proposto !== p.proposto ||
    data.valor_anterior !== p.atual ||
    data.trecho !== p.trecho ||
    data.attachment_id !== p.anexo ||
    data.status !== "pending" ||
    Date.parse(data.expires_at) <= Date.now()
  )
    throw new Impedimento(mudou);
  return { id: p.id, versao: data.proposed_at };
}
