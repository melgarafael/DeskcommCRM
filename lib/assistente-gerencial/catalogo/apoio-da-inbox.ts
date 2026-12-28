import "server-only";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarRascunho, lerRascunho } from "@/lib/inbox/rascunho-sugerido";
import {
  subirMidiaDaConversa,
  BUCKET_DA_MIDIA_OUTBOUND,
} from "@/lib/messaging/media/upload-da-conversa";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import {
  registrarNotaDoAgente,
  encerrarChamadoPeloAgente,
  resolverAvisosDoCaso,
} from "@/lib/agent-engine/agent/human-cases";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import type { ContextoPlano } from "./preparar-plano";
import {
  alvoInbox,
  idDaConversa,
  detalhesCaso,
  exigir,
  preencher,
  type FontesInbox,
} from "./leitura-do-apoio";
import { passoInbox, type PassoInbox, type PedidoAtendimento } from "./apoio-inbox-schema";
import { validarArquivo } from "./arquivo-da-inbox";

type Efeito = PassoInbox["efeito"];
type Caso = Extract<Efeito, { caso: string }>;
export async function proporApoio(c: ContextoPlano, q: PedidoAtendimento, f: FontesInbox) {
  exigir(
    (await catalogoDoOperador(c)).some((o) => o.id === q.acao),
    "Sem permissão para esta operação.",
  );
  const id = idDaConversa(f, q.conversa);
  const alvo = await alvoInbox(c, id);
  let efeito: Efeito;
  if (q.acao === "rascunho_inbox") {
    exigir(!!q.texto !== !!q.preenchimento, "Escolha o texto ou uma resposta já preenchida.");
    const preenchido = q.preenchimento ? f.preenchimentos.get(q.preenchimento) : null;
    if (q.preenchimento)
      exigir(preenchido?.conversa === id, "Confira a resposta e a conversa escolhida.");
    efeito = {
      acao: q.acao,
      texto: preenchido?.texto ?? q.texto!,
      modelo: preenchido?.modelo ?? null,
    };
  } else if (q.acao === "arquivo_inbox") efeito = { acao: q.acao };
  else {
    exigir(f.casos.get(q.caso) === id, "Confira o caso nesta conversa.");
    const { caso: x, ultimo } = await detalhesCaso(c, id, q.caso);
    efeito = {
      acao: q.acao,
      caso: q.caso,
      titulo: x.title,
      estado: x.status,
      versao: x.updated_at,
      ultimo,
      nota: q.nota,
    };
  }
  const p = passoInbox.parse({ tipo: "apoio_inbox", operacao: randomUUID(), ...alvo, efeito });
  await revisarApoio(c, p);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    publico: null,
    fuso: "UTC",
    vence: new Date(Date.now() + 300000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
export async function revisarApoio(c: ContextoPlano, p: PassoInbox) {
  const v = await alvoInbox(c, p.id),
    e = p.efeito;
  exigir(
    v.contatoId === p.contatoId &&
      v.pessoa === p.pessoa &&
      v.canal === p.canal &&
      v.versao === p.versao &&
      v.revisao === p.revisao &&
      v.entrada === p.entrada,
  );
  if (e.acao === "rascunho_inbox" && e.modelo) {
    const preenchido = await preencher(c, e.modelo, p.contatoId);
    exigir(!preenchido.lacunas.length && preenchido.texto.trim() === e.texto);
  }
  if ("caso" in e) {
    const { caso: x, ultimo } = await detalhesCaso(c, p.id, e.caso);
    exigir(["awaiting_human", "awaiting_lead"].includes(x.status), "Este caso já foi encerrado.");
    exigir(
      e.versao === x.updated_at &&
        e.estado === x.status &&
        e.ultimo === ultimo &&
        e.titulo === x.title,
    );
  }
}
async function gravarCaso(c: ContextoPlano, conversa: string, e: Caso) {
  const db = await getRequestPool().connect();
  let descartar = false;
  try {
    await db.query("begin");
    const trava = await db.query(
      "select id from agent_cases where organization_id=$1 and id=$2 and conversation_id=$3 and updated_at=$4 and status=$5 for update",
      [c.org, e.caso, conversa, e.versao, e.estado],
    );
    exigir(trava.rowCount === 1);
    const anterior = await db.query(
      "select id from agent_case_events where organization_id=$1 and case_id=$2 order by created_at desc,id desc limit 1",
      [c.org, e.caso],
    );
    exigir((anterior.rows[0]?.id ?? null) === e.ultimo);
    if (e.acao === "anotar_caso") exigir(await registrarNotaDoAgente(db, c.org, e.caso, e.nota));
    else {
      exigir(
        await encerrarChamadoPeloAgente(db, c.org, e.caso, { desfecho: "resolvido", nota: e.nota }),
      );
      await resolverAvisosDoCaso(db, c.org, e.caso);
    }
    // Apenas o evento que esta transação escreveu, mesmo com notas idênticas.
    const evento = await db.query(
      "select id from agent_case_events where organization_id=$1 and case_id=$2 and kind='agent_noted' and actor_kind='agent' and body=$3 and xmin=pg_current_xact_id()::xid",
      [c.org, e.caso, e.nota],
    );
    exigir(evento.rowCount === 1);
    await db.query("commit");
    return z.uuid().parse(evento.rows[0].id);
  } catch (err) {
    try {
      await db.query("rollback");
    } catch {
      descartar = true;
    }
    throw err;
  } finally {
    db.release(descartar);
  }
}
function autoria(c: ContextoPlano, p: PassoInbox) {
  const e = p.efeito;
  const action = (
    {
      anotar_caso: "ai.case_noted_by_agent",
      resolver_caso: "ai.case_closed_by_agent",
      arquivo_inbox: "assistant.media_uploaded",
      rascunho_inbox: "conversation.draft_created",
    } as const
  )[e.acao];
  return {
    action,
    organizationId: c.org,
    actorUserId: c.usuario,
    resourceType: "caso" in e ? "agent_case" : "conversation",
    resourceId: "caso" in e ? e.caso : p.id,
    requestId: p.operacao,
  };
}
const resumo = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export async function gravarApoio(c: ContextoPlano, p: PassoInbox, antes: () => Promise<void>) {
  exigir(!(await requireSupportWrite()), "Sem permissão para esta operação.");
  await revisarApoio(c, p);
  const e = p.efeito,
    destino = { organizationId: c.org, conversationId: p.id };
  await antes();
  if (e.acao === "rascunho_inbox") {
    const r = await criarRascunho(createAdminClient(), {
      ...destino,
      texto: e.texto,
      origem: "Assistente do CRM",
    });
    exigir(r.ok, "Não consegui guardar o rascunho.");
    await audit({ ...autoria(c, p), metadata: { draft_id: r.draftId } });
  } else if (e.acao === "arquivo_inbox") {
    const arquivo = c.arquivo;
    exigir(arquivo && (await validarArquivo(arquivo)), "Escolha um PDF, PNG ou JPEG de até 10 MB.");
    const bytes = Buffer.from(await arquivo.arrayBuffer());
    const r = await subirMidiaDaConversa(c.db, {
      ...destino,
      bytes,
      mime: arquivo.type,
      filename: arquivo.name,
    });
    exigir(r.ok, "Não consegui guardar o arquivo.");
    await audit({
      ...autoria(c, p),
      metadata: {
        objeto: r.midia.storagePath.split("/").at(-1),
        bytes: r.midia.sizeBytes,
        resumo: resumo(bytes),
      },
    });
  } else {
    const evento = await gravarCaso(c, p.id, e);
    await audit({ ...autoria(c, p), metadata: { evento, via: "assistente" } });
  }
}
export async function conferirApoio(c: ContextoPlano, p: PassoInbox) {
  const v = await alvoInbox(c, p.id);
  exigir(v.contatoId === p.contatoId && v.canal === p.canal);
  const e = p.efeito,
    a = autoria(c, p),
    admin = createAdminClient();
  const caso = "caso" in e ? await detalhesCaso(c, p.id, e.caso) : null;
  const { data } = await admin
    .from("api_audit_log")
    .select("metadata,created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("request_id", p.operacao)
    .eq("action", a.action)
    .eq("resource_type", a.resourceType)
    .eq("resource_id", a.resourceId)
    .maybeSingle()
    .throwOnError();
  exigir(data, "Comprovante indisponível. Confira o histórico antes de repetir.");
  const recibo = { id: p.operacao, versao: data.created_at };
  if (e.acao === "rascunho_inbox") {
    const { draft_id } = z.object({ draft_id: z.uuid() }).parse(data.metadata);
    const r = await lerRascunho(admin, {
      organizationId: c.org,
      conversationId: p.id,
      draftId: draft_id,
    });
    exigir(r.estado === "sugerido" && r.texto === e.texto);
    return { ...recibo, id: draft_id };
  }
  if (e.acao === "arquivo_inbox") {
    const m = z
      .object({
        objeto: z.string().regex(/^out-[0-9a-f-]{36}\.(?:jpe?g|png|pdf)$/),
        bytes: z.number(),
        resumo: z.string(),
      })
      .parse(data.metadata);
    const arquivo = c.org + "/" + p.id + "/" + m.objeto;
    const r = await admin.storage.from(BUCKET_DA_MIDIA_OUTBOUND).download(arquivo);
    exigir(
      r.data &&
        r.data.size === m.bytes &&
        resumo(Buffer.from(await r.data.arrayBuffer())) === m.resumo,
    );
    return { ...recibo, arquivo };
  }
  const { evento } = z.object({ evento: z.uuid() }).parse(data.metadata);
  const r = await c.db
    .from("agent_case_events")
    .select("body")
    .eq("organization_id", c.org)
    .eq("case_id", e.caso)
    .eq("id", evento)
    .eq("kind", "agent_noted")
    .eq("actor_kind", "agent")
    .maybeSingle()
    .throwOnError();
  exigir(
    r.data?.body === e.nota &&
      caso?.caso.status === (e.acao === "resolver_caso" ? "resolved" : e.estado),
  );
  return recibo;
}
