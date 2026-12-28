import "server-only";
import { retomarLeadHandler } from "@/app/api/v1/leads/_handler";
import { excluirTarefaHandler } from "@/app/api/v1/tasks/_handler";
import { audit } from "@/lib/audit";
import { proporDadoDoContato } from "@/lib/contacts/proposta-de-dado";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { desligarContatoDoNegocio, ligarContatoAoNegocio } from "@/lib/leads/contatos-relacionados";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { aplicarMarcadores } from "@/lib/mcp/tools/governance";
import { createAdminClient } from "@/lib/supabase/admin";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { exigirRegistro as exigir, lerAlvo, lerNegocio } from "./leitura-do-registro";
import { autoria, revisarRegistro, vinculo } from "./revisao-do-registro";
import { reciboDaOperacao } from "../recibo-do-operador";
import type { PassoRegistro } from "./registro-comercial-schema";

const alvos = {
  negocio: "lead",
  contato: "contact",
  conversa_selecionada: "conversation",
} as const;
export async function gravarRegistro(
  c: ContextoPlano,
  p: PassoRegistro,
  antes: () => Promise<void>,
) {
  if (await requireSupportWrite())
    throw new Impedimento("Acompanhamento sem permissão de escrita.");
  await revisarRegistro(c, p);
  const e = p.efeito,
    ctx = autoria(c, p.operacao);
  await antes();
  switch (e.acao) {
    case "apagar_tarefa":
      await excluirTarefaHandler(c.db, ctx, { id: e.alvo.id }, e.alvo.versao);
      break;
    case "marcar":
      await aplicarMarcadores(
        {
          target_kind: alvos[e.alvo.origem],
          target_id: e.alvo.id,
          add: e.adicionar,
          remove: e.remover,
        },
        { actor: ctx.actor, organizationId: c.org, supabase: c.db, requestId: p.operacao },
        e.alvo.versao,
        createAdminClient(),
      );
      break;
    case "propor_dado": {
      const r = await proporDadoDoContato(createAdminClient(), {
        organizationId: c.org,
        contactId: e.alvo.id,
        campo: e.campo,
        valor: e.valor,
        trecho: e.valor,
        somenteProposta: true,
      });
      exigir(r.criada, "Confira as sugestões pendentes na ficha.");
      await audit({
        action: "contact.field_proposed",
        organizationId: c.org,
        actorUserId: c.usuario,
        resourceType: "contact",
        resourceId: e.alvo.id,
        requestId: p.operacao,
        metadata: { campo: e.campo, proposal_id: r.id, via: "assistente" },
      });
      break;
    }
    case "encerrar_negocio": {
      const r = await encerraDemanda(c.db, ctx, {
        leadId: e.alvo.id,
        desfecho: e.resultado,
        motivo: e.motivo,
        travaOtimista: true,
        revisao: { versao: e.alvo.versao, destino: e.destino.id },
      });
      exigir(!r.jaEstava);
      break;
    }
    case "participante": {
      const escrever = e.modo === "vincular" ? ligarContatoAoNegocio : desligarContatoDoNegocio;
      const r = await escrever(c.db, {
        organizationId: c.org,
        leadId: e.alvo.id,
        contactId: e.contato.id,
        papel: e.papel,
        requestId: p.operacao,
        actorUserId: c.usuario,
        actorApiTokenId: null,
        revisado: e.anterior,
      });
      exigir(r.ok && (e.modo === "vincular" || r.removido));
      break;
    }
    case "retomar_negocio":
      await retomarLeadHandler(c.db, ctx, e.alvo.id, { stage_id: e.destino.id });
      break;
  }
}
export async function conferirRegistro(c: ContextoPlano, p: PassoRegistro) {
  const e = p.efeito,
    id = e.alvo.id,
    op = p.operacao;
  if (e.acao === "apagar_tarefa") {
    await acesso(c, "crm_tasks");
    const recibo = await reciboDaOperacao(c, op, "crm_tasks", "crm_task.deleted", id);
    // RLS pode esconder uma tarefa que ainda existe. Verifique só o ID após a prova de autoria.
    const { data } = await createAdminClient()
      .from("crm_tasks")
      .select("id")
      .eq("organization_id", c.org)
      .eq("id", id)
      .maybeSingle()
      .throwOnError();
    exigir(!data);
    return recibo;
  }
  const { alvo } = await lerAlvo(c, e.alvo.origem, id);
  exigir(alvo.ficha === e.alvo.ficha);
  if (e.acao === "marcar") {
    const tipo = alvos[alvo.origem];
    exigir(
      alvo.marcadores.length === e.depois.length &&
        e.depois.every((t) => alvo.marcadores.includes(t)),
    );
    return reciboDaOperacao(c, op, tipo, tipo + ".tags_changed", id);
  }
  if (e.acao === "propor_dado") {
    const recibo = await reciboDaOperacao(c, op, "contact", "contact.field_proposed", id);
    const { data: r } = await createAdminClient()
      .from("api_audit_log")
      .select("metadata")
      .eq("organization_id", c.org)
      .eq("actor_user_id", c.usuario)
      .eq("request_id", op)
      .eq("action", "contact.field_proposed")
      .eq("resource_id", id)
      .maybeSingle()
      .throwOnError();
    const meta = r?.metadata;
    exigir(
      meta &&
        typeof meta === "object" &&
        !Array.isArray(meta) &&
        typeof meta.proposal_id === "string",
    );
    const { data } = await createAdminClient()
      .from("contact_field_proposals")
      .select("id")
      .eq("organization_id", c.org)
      .eq("id", meta.proposal_id)
      .eq("contact_id", id)
      .eq("campo", e.campo)
      .eq("valor_proposto", e.valor)
      .eq("status", "pending")
      .maybeSingle()
      .throwOnError();
    exigir(data);
    return recibo;
  }
  if (e.acao === "participante") {
    await lerAlvo(c, "contato", e.contato.id);
    const v = await vinculo(c, id, e.contato.id);
    exigir(e.modo === "desligar" ? !v : v && v.papel === e.papel);
    return reciboDaOperacao(
      c,
      op,
      "crm_lead",
      e.modo === "vincular" ? "lead.participant_added" : "lead.participant_removed",
      id,
    );
  }
  const n = await lerNegocio(c, id);
  if (e.acao === "encerrar_negocio") {
    exigir(n.status === e.resultado && n.stage_id === e.destino.id);
    if (e.motivo) exigir((e.resultado === "won" ? n.won_reason : n.lost_reason) === e.motivo);
    return reciboDaOperacao(c, op, "crm_lead", "lead." + e.resultado, id);
  }
  const recibo = await reciboDaOperacao(c, op, "crm_lead", "lead.created");
  const nova = await lerNegocio(c, recibo.id);
  exigir(
    recibo.id !== id &&
      n.status === e.alvo.situacao &&
      nova.retomado_de_lead_id === id &&
      nova.source === "retomada" &&
      nova.status === "open" &&
      nova.contact_id === n.contact_id &&
      nova.pipeline_id === n.pipeline_id &&
      nova.stage_id === e.destino.id,
  );
  return recibo;
}
