import "server-only";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { motivosDoFunil, opcoesDeMotivoDePerda } from "@/lib/leads/motivos-de-perda-do-funil";
import { randomUUID } from "node:crypto";
import { listarMarcadores } from "@/lib/operacao/marcadores-e-time";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import { contatoComercial } from "./venda-do-operador";
import { conversaVisivel, membrosDaEquipe } from "./fila-do-operador";
import { chaveDoPasso } from "../assinatura-do-plano";
import type { AlvoRegistro, ConsultaRegistro } from "./registro-comercial-schema";

export type RegistrosConsultados = Map<string, AlvoRegistro>;
export const negado = "Sem permissão para esta operação.";
export function exigirRegistro(ok: unknown, motivo = mudou): asserts ok {
  if (!ok) throw new Impedimento(motivo);
}
async function ficha(c: ContextoPlano, id: string) {
  await acesso(c, "contacts");
  const { data: f } = await c.db
    .from("contacts")
    .select(
      "id,name,source,display_name,created_at,updated_at,phone_number,email,birthdate,ai_opt_out,is_blocked,tags",
    )
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .maybeSingle()
    .throwOnError();
  exigirRegistro(f?.name);
  return { ...f, name: f.name };
}
export async function lerNegocio(c: ContextoPlano, id: string) {
  await acesso(c, "crm_leads");
  const { data: n } = await c.db
    .from("crm_leads")
    .select(
      "id,title,updated_at,contact_id,pipeline_id,stage_id,owner_user_id,owner_agent_id,value_cents,currency,status,lost_reason,won_reason,retomado_de_lead_id,source,tags",
    )
    .eq("organization_id", c.org)
    .eq("id", id)
    .maybeSingle()
    .throwOnError();
  exigirRegistro(n?.contact_id);
  return { ...n, contact_id: n.contact_id };
}
async function localizar(
  c: ContextoPlano,
  nome: string,
  pessoa: string | null,
  situacao: string | null,
) {
  await acesso(c, "crm_leads");
  await acesso(c, "contacts");
  let q = c.db
    .from("crm_leads")
    .select("id,contact_id,contacts!crm_leads_contact_id_fkey!inner(name)")
    .eq("organization_id", c.org)
    .eq("contacts.organization_id", c.org)
    .eq("contacts.is_personal", false)
    .eq("contacts.is_anonymized", false)
    .is("contacts.is_merged_into", null)
    .ilike("title", termo(nome));
  if (pessoa) q = q.ilike("contacts.name", termo(pessoa));
  if (situacao) q = q.eq("status", situacao);
  const { data } = await q.limit(2).throwOnError();
  return unico(data, "Informe um único negócio pelo título, contato e situação.");
}
export async function lerAlvo(c: ContextoPlano, origem: AlvoRegistro["origem"], id: string) {
  const assinar = (dados: unknown) =>
    chaveDoPasso(c.org, "registro_comercial", [c.usuario, origem, id, dados]);
  if (origem === "contato") {
    const f = await ficha(c, id);
    return {
      alvo: {
        origem,
        id,
        nome: f.name,
        pessoa: f.name,
        ficha: id,
        versao: f.updated_at,
        marcadores: f.tags,
        etapa: null,
        situacao: null,
        assinatura: assinar(f),
      } satisfies AlvoRegistro,
      dados: {
        nome: f.name,
        apelido: f.display_name,
        origem: f.source,
        criado_em: f.created_at,
        tem_email: !!f.email,
        tem_telefone: !!f.phone_number,
        tem_nascimento: !!f.birthdate,
        bloqueado: f.is_blocked,
        recusou_ia: f.ai_opt_out,
      },
    };
  }
  if (origem === "conversa_selecionada") {
    const v = await conversaVisivel(c, id);
    exigirRegistro(v.contact_id && !v.is_group);
    const f = await ficha(c, v.contact_id);
    const { data: r } = await c.db
      .from("conversations")
      .select("tags,updated_at")
      .eq("organization_id", c.org)
      .eq("id", id)
      .eq("contact_id", f.id)
      .maybeSingle()
      .throwOnError();
    exigirRegistro(r && r.updated_at === v.updated_at);
    return {
      alvo: {
        origem,
        id,
        nome: v.channel,
        pessoa: f.name,
        ficha: f.id,
        versao: r.updated_at,
        marcadores: r.tags ?? [],
        etapa: null,
        situacao: v.status,
        assinatura: assinar([v.service_revision, r, f.id, f.name]),
      } satisfies AlvoRegistro,
      dados: { canal: v.channel, pessoa: f.name },
    };
  }
  const n = await lerNegocio(c, id),
    f = await ficha(c, n.contact_id);
  await acesso(c, "pipelines");
  const { data: s } = await c.db
    .from("crm_stages")
    .select("name")
    .eq("organization_id", c.org)
    .eq("pipeline_id", n.pipeline_id)
    .eq("id", n.stage_id)
    .maybeSingle()
    .throwOnError();
  const { data: funil } = await c.db
    .from("crm_pipelines")
    .select("name,updated_at,settings")
    .eq("organization_id", c.org)
    .eq("id", n.pipeline_id)
    .eq("is_archived", false)
    .maybeSingle()
    .throwOnError();
  exigirRegistro(s && funil);
  const motivos = opcoesDeMotivoDePerda(motivosDoFunil(funil.settings)).map((m) => m.valor);
  const dono = n.owner_user_id
    ? ((await membrosDaEquipe(c)).find((x) => x.user_id === n.owner_user_id)?.full_name ??
      "Pessoa da equipe")
    : n.owner_agent_id
      ? "Agente"
      : null;
  return {
    alvo: {
      origem,
      id,
      nome: n.title,
      pessoa: f.name,
      ficha: f.id,
      versao: n.updated_at,
      marcadores: n.tags,
      etapa: s.name,
      situacao: n.status,
      assinatura: assinar([n, s, { name: funil.name, updated_at: funil.updated_at }, f.name, dono]),
    } satisfies AlvoRegistro,
    motivos,
    dados: {
      titulo: n.title,
      pessoa: f.name,
      funil: funil.name,
      etapa: s.name,
      situacao: n.status,
      responsavel: dono,
      valor_centavos: n.value_cents,
      moeda: n.currency,
      ...(n.status === "open" && {
        motivos_de_perda: motivos.map((valor) => ({ valor, nome: rotuloDoMotivoDePerda(valor) })),
      }),
    },
  };
}
export async function consultarRegistro(
  c: ContextoPlano,
  q: ConsultaRegistro,
  telas: readonly string[],
  registros: RegistrosConsultados,
  selecionada: string | null,
) {
  const tela =
    q.fonte === "contato" ? "/app/contacts" : q.fonte === "negocio" ? "/app/kanban" : "/app/inbox";
  exigirRegistro(telas.includes(tela), negado);
  if (q.fonte === "marcadores") {
    await acesso(c, "conversations");
    const marcadores = await listarMarcadores(
      {
        supabase: c.db,
        organizationId: c.org,
        requestId: c.requestId,
        actor: { type: "user", id: c.usuario },
      },
      { limite: 60, somenteComerciais: true },
    );
    return {
      tela,
      marcadores,
      escopo:
        "Até 60 marcadores oficiais ou usados na amostra de até 2000 conversas comerciais visíveis.",
    };
  }
  exigirRegistro(telas.includes("/app/contacts"), negado);
  let id: string;
  if (q.fonte === "conversa_selecionada") {
    exigirRegistro(selecionada, "Selecione a conversa na Inbox.");
    id = selecionada;
  } else if (q.negocio) {
    exigirRegistro(telas.includes("/app/kanban"), negado);
    const n = await localizar(c, q.negocio, q.pessoa, q.fonte === "negocio" ? q.situacao : null);
    const alvo = q.fonte === "negocio" ? n.id : n.contact_id;
    exigirRegistro(alvo);
    id = alvo;
  } else {
    exigirRegistro(q.fonte === "contato");
    id = await contatoComercial(c, q.pessoa);
  }
  const { alvo, dados } = await lerAlvo(c, q.fonte, id);
  if (q.fonte !== "conversa_selecionada" && q.pessoa)
    exigirRegistro(q.pessoa.toLowerCase() === alvo.pessoa.toLowerCase());
  if (q.fonte === "negocio")
    exigirRegistro(
      q.negocio.toLowerCase() === alvo.nome.toLowerCase() &&
        (!q.situacao || q.situacao === alvo.situacao),
    );
  const referencia = randomUUID();
  registros.set(referencia, alvo);
  return {
    tela: q.fonte === "contato" ? tela + "/" + id : tela,
    referencia,
    ...dados,
    marcadores: alvo.marcadores,
  };
}
