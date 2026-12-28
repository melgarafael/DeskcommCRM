import "server-only";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { POST as retomar } from "@/app/api/v1/ai/followups/enrollments/[id]/resume/route";
import { lerPausaDaRetomada, podeRetomar, retomadaApos } from "@/lib/followup/intervencao";
import { montarRevisao } from "./plano";
import { acesso, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import type { Passo, ReciboDoPasso } from "./plano";

type Retomada = Extract<Passo, { tipo: "retomada" }>;
const abrir = "Abra o acompanhamento que deseja retomar ou consulte a rotina na conversa da Inbox.";
const confirmar = "Confira a retomada no histórico do acompanhamento antes de repetir.";

async function ler(c: ContextoPlano, id: string, conversa: string | null) {
  await acesso(c, "followup_enrollments");
  if (conversa) {
    await acesso(c, "conversations");
    const { data } = await c.db
      .from("conversations")
      .select("id,contact_id,contato:contacts!contact_id!inner(is_personal)")
      .eq("organization_id", c.org)
      .eq("id", conversa)
      .eq("contato.organization_id", c.org)
      .eq("contato.is_personal", false)
      .maybeSingle()
      .throwOnError();
    if (!data) throw new Impedimento(abrir);
    return carregar(c, id, { conversa, contato: data.contact_id });
  }
  return carregar(c, id);
}
async function carregar(
  c: ContextoPlano,
  id: string,
  alvo?: { conversa: string; contato: string },
) {
  let q = c.db
    .from("followup_enrollments")
    .select(
      "id,status,updated_at,next_eval_at,contact_id,contato:contacts!contact_id!inner(name,display_name),fluxo:followup_flow_pointers!pointer_id!inner(name)",
    )
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("contato.organization_id", c.org)
    .eq("contato.is_personal", false)
    .eq("fluxo.organization_id", c.org)
    .eq("fluxo.surface", "followup");
  if (alvo) q = q.eq("conversation_id", alvo.conversa).eq("contact_id", alvo.contato);
  const { data } = await q.maybeSingle().throwOnError();
  if (!data) throw new Impedimento(abrir);
  return data;
}
export async function proporRetomada(
  c: ContextoPlano,
  caminho: string,
  conversa: string | null,
  referencia?: string | null,
) {
  const inbox = caminho === "/app/inbox" && conversa;
  const id = z
    .uuid()
    .safeParse(
      inbox ? referencia : /^\/app\/ai\/followups\/enrollments\/([^/]+)\/?$/.exec(caminho)?.[1],
    );
  if (!id.success) throw new Impedimento(abrir);
  const d = await ler(c, id.data, inbox || null);
  if (!podeRetomar(d.status))
    throw new Impedimento("Este follow-up não está pausado por uma pessoa.");
  const pausa = await lerPausaDaRetomada(c.db, c.org, id.data);
  if (pausa.error) throw new Impedimento("Não foi possível consultar a espera da pausa.");
  const volta = retomadaApos(pausa.payload, new Date(0));
  const p: Retomada = {
    tipo: "retomada",
    id: d.id,
    versao: d.updated_at,
    nome: d.fluxo.name,
    pessoa: nomeDoContato(d.contato) ?? "",
    contatoId: d.contact_id,
    conversa: inbox || null,
    operacao: randomUUID(),
    pausa: pausa.id ?? null,
    esperaMs: Date.parse(volta.next_eval_at),
    estadoDeVolta: volta.status,
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 900000).toISOString(),
    fuso: "UTC",
    passos: [p],
    conferidos: [],
    publico: null,
  });
}

export async function executarRetomada(
  c: ContextoPlano,
  p: Retomada,
  origem: string,
  antes: () => Promise<void>,
) {
  const d = await ler(c, p.id, p.conversa);
  if (
    !podeRetomar(d.status) ||
    d.updated_at !== p.versao ||
    d.contact_id !== p.contatoId ||
    d.fluxo.name !== p.nome ||
    (nomeDoContato(d.contato) ?? "") !== p.pessoa
  )
    throw new Impedimento(mudou);
  await antes();
  const r = await retomar(
    new NextRequest(new URL("/api/v1/ai/followups/enrollments/" + p.id + "/resume", origem), {
      method: "POST",
    }),
    {
      params: Promise.resolve({ id: p.id }),
      revisao: {
        org: c.org,
        usuario: c.usuario,
        atualizadoEm: p.versao,
        operacao: p.operacao,
        pausa: p.pausa,
        esperaMs: p.esperaMs,
        estadoDeVolta: p.estadoDeVolta,
      },
    },
  );
  if (!r.ok) throw new Impedimento(r.status === 409 ? mudou : confirmar);
}

export async function conferirRetomada(c: ContextoPlano, p: Retomada): Promise<ReciboDoPasso> {
  const d = await ler(c, p.id, p.conversa);
  const { data } = await c.db
    .from("followup_enrollment_events")
    .select("created_at,payload")
    .eq("organization_id", c.org)
    .eq("enrollment_id", p.id)
    .eq("event_type", "resumed_manual")
    .eq("payload->>revisao_do_operador", p.operacao)
    .eq("payload->>actor_user_id", c.usuario)
    .maybeSingle()
    .throwOnError();
  const evento = z
    .object({
      status: z.enum(["waiting_reply", "active"]),
      next_eval_at: z.iso.datetime({ offset: true }),
    })
    .safeParse(data?.payload);
  if (
    !data ||
    !evento.success ||
    evento.data.status !== p.estadoDeVolta ||
    d.contact_id !== p.contatoId
  )
    throw new Impedimento(confirmar);
  const avancou =
    evento.data.status !== d.status ||
    !d.next_eval_at ||
    Date.parse(d.next_eval_at) !== Date.parse(evento.data.next_eval_at);
  return {
    id: p.id,
    versao: data.created_at,
    retomada: { estado: evento.data.status, proxima: evento.data.next_eval_at, avancou },
  };
}
