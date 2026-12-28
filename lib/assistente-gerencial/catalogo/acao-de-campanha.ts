import "server-only";
import { z } from "zod";
import { hashDoEndereco, normalizarEndereco } from "@/lib/campanhas/exclusoes";
import { recusouMarketing, baseLegalValida } from "@/lib/campanhas/elegibilidade";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { FILTRO_VAZIO, filtroDeAudienciaSchema } from "@/lib/campanhas/audiencia";
import { POST as previa } from "@/app/api/v1/campaigns/preview/route";
import { POST as aplicar } from "@/app/api/v1/campaigns/[id]/[acao]/route";
import { createAdminClient } from "@/lib/supabase/admin";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { passoCadastro, type PassoAcaoCampanha } from "./cadastro-comercial-schema";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";

const consentimentoRegistrado = z.object({
  marketing: z.object({ granted_at: z.string().trim().min(1) }),
});
async function ler(
  c: ContextoPlano,
  acao: PassoAcaoCampanha["acao"],
  alvo: { nome: string } | { id: string },
) {
  await acesso(c, "campaigns");
  const consulta = c.db
    .from("campaigns")
    .select(
      "id,updated_at,name,status,message_mode,message_body,channel_session_id,email_subject,base_legal,lia_ref,audience_filter,midia_storage_path,snapshot_total,snapshot_eligible,snapshot_excluded",
    )
    .eq("organization_id", c.org);
  const { data } = await (
    "id" in alvo ? consulta.eq("id", alvo.id) : consulta.ilike("name", termo(alvo.nome))
  )
    .limit(2)
    .throwOnError();
  const linha = unico(data, "Identifique uma única campanha para revisar.");
  if (linha.status !== (acao === "preparar" ? "draft" : "ready"))
    throw new Impedimento("Confira o estado da campanha antes de continuar.");
  if (linha.message_mode === "email")
    throw new Impedimento(
      "O CRM permite salvar o rascunho de e-mail. O envio por esse canal ainda está indisponível.",
    );
  if (!baseLegalValida({ baseLegal: linha.base_legal, liaRef: linha.lia_ref }))
    throw new Impedimento("Confira a base legal da campanha.");
  if (!linha.message_body || linha.midia_storage_path || linha.message_mode !== "text")
    throw new Impedimento("Confira o conteúdo completo na tela da campanha.");
  const filtro = filtroDeAudienciaSchema.safeParse(linha.audience_filter);
  if (
    !filtro.success ||
    hashDoCorpo(filtro.data) !==
      hashDoCorpo({
        ...FILTRO_VAZIO,
        com_todas_tags: filtro.data.com_todas_tags,
        sem_tags: filtro.data.sem_tags,
      }) ||
    !filtro.data.com_todas_tags.length
  )
    throw new Impedimento("Confira esse recorte de público na tela da campanha.");
  if (!linha.channel_session_id)
    throw new Impedimento("Identifique uma única conexão para a campanha.");
  await acesso(c, "channel_sessions");
  const { data: s } = await c.db
    .from("channel_sessions")
    .select("display_name")
    .eq("organization_id", c.org)
    .eq("id", linha.channel_session_id)
    .maybeSingle()
    .throwOnError();
  if (!s?.display_name) throw new Impedimento("Identifique uma única conexão para a campanha.");
  const canal = s.display_name;
  const amostra: string[] = [];
  let total: number,
    elegiveis: number,
    excluidos: number,
    motivos: Record<string, number> = {},
    assinaturaDoPublico: string | null = null;
  if (acao === "preparar") {
    const res = await previa(
      new NextRequest("http://localhost/api/v1/campaigns/preview", {
        method: "POST",
        body: JSON.stringify({
          campaign_id: linha.id,
          audience_filter: filtro.data,
          message_body: linha.message_body,
          canal: "whatsapp",
        }),
      }),
    );
    if (!res.ok) throw new Impedimento("Não foi possível conferir o público da campanha.");
    const p = passoCadastro.shape.publico
      .unwrap()
      .strip()
      .parse((await res.json()).data);
    if (p.truncado) throw new Impedimento("Confira esse recorte de público na tela da campanha.");
    ({ total, elegiveis, excluidos, motivos } = p);
  } else {
    // A matriz assinada inclui a identidade e o conteúdo congelado de cada destinatário.
    // Só os nomes elegíveis da amostra podem sair do servidor.
    const { data: lista } = await c.db
      .from("campaign_recipients")
      .select(
        "id,contact_id,eligibility_status,exclusion_reason,recipient_address,rendered_body,variables,content_version,status",
      )
      .eq("organization_id", c.org)
      .eq("campaign_id", linha.id)
      .order("id")
      .limit(501)
      .throwOnError();
    total = lista.length;
    const incluidos = lista.filter((r) => r.eligibility_status === "eligible");
    elegiveis = incluidos.length;
    excluidos = total - elegiveis;
    if (
      !elegiveis ||
      total > 500 ||
      total !== linha.snapshot_total ||
      elegiveis !== linha.snapshot_eligible ||
      excluidos !== linha.snapshot_excluded ||
      incluidos.some((r) => r.status !== "pending")
    )
      throw new Impedimento("Confira a lista preparada na tela da campanha.");
    for (const r of lista)
      if (r.exclusion_reason) motivos[r.exclusion_reason] = (motivos[r.exclusion_reason] ?? 0) + 1;
    for (let i = 0; i < incluidos.length; i += 50) {
      const lote = incluidos.slice(i, i + 50);
      const enderecos = new Map(lote.map((r) => [r.contact_id, r.recipient_address]));
      const { data: pessoas } = await c.db
        .from("contacts")
        .select("id,name,phone_number,consent")
        .eq("organization_id", c.org)
        .eq("is_personal", false)
        .eq("is_anonymized", false)
        .eq("is_blocked", false)
        .in(
          "id",
          lote.map((r) => r.contact_id),
        )
        .order("id")
        .throwOnError();
      if (
        pessoas.length !== lote.length ||
        pessoas.some(
          (p) =>
            !p.phone_number ||
            normalizarEndereco(p.phone_number) !== normalizarEndereco(enderecos.get(p.id) ?? "") ||
            recusouMarketing(p.consent) ||
            (linha.base_legal === "consent" &&
              !consentimentoRegistrado.safeParse(p.consent).success),
        )
      )
        throw new Impedimento(
          "O público mudou ou falta consentimento registrado. Revise os destinatários.",
        );
      const { data: vetos } = await c.db
        .from("campaign_suppressions")
        .select("id")
        .eq("organization_id", c.org)
        .in(
          "recipient_address_hash",
          pessoas.map((p) => hashDoEndereco(p.phone_number!)),
        )
        .limit(1)
        .throwOnError();
      if (vetos.length)
        throw new Impedimento(
          "O público mudou ou falta consentimento registrado. Revise os destinatários.",
        );
      amostra.push(
        ...pessoas.flatMap((p) => (p.name ? [p.name] : [])).slice(0, 12 - amostra.length),
      );
    }
    assinaturaDoPublico = hashDoCorpo(lista);
  }
  return {
    id: linha.id,
    versao: linha.updated_at,
    nome: linha.name,
    canal,
    mensagem: linha.message_body,
    assunto: linha.email_subject,
    baseLegal: linha.base_legal,
    referencia: linha.lia_ref,
    incluir: filtro.data.com_todas_tags,
    excluir: filtro.data.sem_tags,
    total,
    elegiveis,
    excluidos,
    motivos,
    amostra,
    assinaturaDoPublico,
  };
}
export async function proporAcaoCampanha(
  c: ContextoPlano,
  nome: string,
  acao: PassoAcaoCampanha["acao"],
) {
  const permitidas = await catalogoDoOperador(c);
  if (
    !permitidas.some(
      (o) => o.id === (acao === "preparar" ? "preparar_publico" : "iniciar_campanha"),
    )
  )
    throw new Impedimento("Sem permissão para esta operação.");
  const p: PassoAcaoCampanha = {
    tipo: "acao_campanha",
    acao,
    operacao: randomUUID(),
    ...(await ler(c, acao, { nome })),
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    vence: new Date(Date.now() + 15 * 60000).toISOString(),
    publico: null,
    passos: [p],
    conferidos: [],
  });
}
export async function revisarAcaoCampanha(c: ContextoPlano, p: PassoAcaoCampanha) {
  const atual = { ...p, ...(await ler(c, p.acao, { id: p.id })) };
  if (hashDoCorpo(p) !== hashDoCorpo(atual)) throw new Impedimento(mudou);
}
export async function executarAcaoCampanha(
  c: ContextoPlano,
  p: PassoAcaoCampanha,
  antes: () => Promise<void>,
) {
  await revisarAcaoCampanha(c, p);
  await antes();
  const res = await aplicar(
    new NextRequest("http://localhost/api/v1/campaigns/" + p.id + "/" + p.acao, { method: "POST" }),
    {
      params: Promise.resolve({ id: p.id, acao: p.acao }),
      revisao: { empresa: c.org, usuario: c.usuario, operacao: p.operacao, versao: p.versao },
    },
  );
  if (!res.ok)
    throw new Impedimento(
      res.status === 409 ? mudou : "O CRM recusou a operação. Confira a campanha.",
    );
}
export async function conferirAcaoCampanha(c: ContextoPlano, p: PassoAcaoCampanha) {
  await acesso(c, "campaigns");
  const { data: linha } = await c.db
    .from("campaigns")
    .select("status,started_at,prepared_at")
    .eq("organization_id", c.org)
    .eq("id", p.id)
    .maybeSingle()
    .throwOnError();
  if (!linha || !(p.acao === "preparar" ? linha.prepared_at : linha.started_at))
    throw new Impedimento(mudou);
  const { data } = await createAdminClient()
    .from("api_audit_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("resource_type", "campaign")
    .eq("resource_id", p.id)
    .eq("request_id", p.operacao)
    .eq("action", p.acao === "preparar" ? "campaign.prepared" : "campaign.started")
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento("Confira a operação no histórico da campanha.");
  return { id: p.id, versao: data.created_at };
}
