/**
 * GET /api/v1/multi-inbox — os números numerados, as listas de leads por etiqueta e o
 * andamento das campanhas multi-inbox mais recentes. Tudo lido do banco; o envio é do
 * motor de campanhas (`lib/campanhas/rodada.ts`).
 *
 * "Livre" = contato com etiqueta, sem conversa nenhuma no CRM e fora de campanha viva.
 * Quem já conversou ou está preso volta à tela com id + etiquetas, para a campanha nova
 * os excluir do recorte (`audience_filter.excluir_contatos`).
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { metaRecomendada, numeroDevePausar } from "@/lib/campanhas/anti-ban";
import { inboxesNumerados, lerMetas } from "@/lib/campanhas/multi-inbox";
import { contatosJaEmCampanha } from "@/lib/campanhas/consulta-de-audiencia";
import { seMultiInboxDesligado } from "@/lib/campanhas/modulo-multi-inbox";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerPaginado } from "@/lib/supabase/pagina";

export const dynamic = "force-dynamic";

const JA_SAIU = new Set(["sent", "delivered", "read", "replied"]);
const NA_FILA = new Set(["pending", "queued", "sending"]);

interface Canal {
  id: string;
  created_at: string;
  provider: string | null;
  metadata: unknown;
  phone_number: string | null;
  display_name: string | null;
  status: string;
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const org = authz.org.orgId;
  const desligado = await seMultiInboxDesligado(requestId, org);
  if (desligado) return desligado;
  const db = createAdminClient();

  const [canais, contatos, conversas, campanhas] = await Promise.all([
    db
      .from("channel_sessions")
      .select("id, created_at, provider, metadata, phone_number, display_name, status")
      .eq("organization_id", org)
      .is("archived_at", null),
    // Paginado: o PostgREST corta cada leitura em `max_rows` (1.000 por padrão).
    lerPaginado<{ id: string; tags: string[] | null }>(
      (inicio, fim, contar) =>
        db
          .from("contacts")
          .select("id, tags", contar ? { count: "exact" } : undefined)
          .eq("organization_id", org)
          .not("phone_number", "is", null)
          .eq("is_blocked", false)
          .eq("is_anonymized", false)
          .is("is_merged_into", null)
          .eq("kind", "person")
          .order("id", { ascending: true })
          .range(inicio, fim),
      10,
    ),
    lerPaginado<{ contact_id: string | null }>(
      (inicio, fim, contar) =>
        db
          .from("conversations")
          .select("contact_id", contar ? { count: "exact" } : undefined)
          .eq("organization_id", org)
          .order("id", { ascending: true })
          .range(inicio, fim),
      50,
    ),
    db
      .from("campaigns")
      .select("id, name, status, metas_por_inbox, intervalo_min_segundos, intervalo_max_segundos, sem_janela, started_at, created_at, scheduled_at, completed_at, cancelled_at, message_body")
      .eq("organization_id", org)
      .not("metas_por_inbox", "is", null)
      .order("created_at", { ascending: false })
      .limit(12),
  ]);
  if (canais.error) return fail("internal_error", canais.error.message, 500, { requestId });
  if (contatos.erro) return fail("internal_error", contatos.erro, 500, { requestId });
  if (conversas.erro) return fail("internal_error", conversas.erro, 500, { requestId });

  // O dia da meta é o de Brasília, o mesmo do motor.
  const inicioDoDia = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })}T00:00:00-03:00`).getTime();
  const numerados = inboxesNumerados((canais.data ?? []) as unknown as Canal[]);
  const ids = numerados.map((c) => c.id);
  // A saúde de cada número HOJE, somando todas as filas (a meta é do número, não da fila).
  const [{ data: hojeBruto }, { data: knobs }] = await Promise.all([
    ids.length
      ? db
          .from("campaign_recipients")
          .select("channel_session_id, status, sent_at, last_attempt_at, last_error_code")
          .eq("organization_id", org)
          .in("channel_session_id", ids)
          .or(`sent_at.gte.${new Date(inicioDoDia).toISOString()},last_attempt_at.gte.${new Date(inicioDoDia).toISOString()}`)
          .limit(5000)
      : Promise.resolve({ data: [] }),
    ids.length ? db.from("channel_knobs").select("channel_session_id, number_activated_at").in("channel_session_id", ids) : Promise.resolve({ data: [] }),
  ]);
  const hojeDe = (id: string) =>
    ((hojeBruto ?? []) as { channel_session_id: string; status: string; sent_at: string | null; last_attempt_at: string | null; last_error_code: string | null }[]).filter(
      (r) => r.channel_session_id === id,
    );
  const ativacao = new Map(((knobs ?? []) as { channel_session_id: string; number_activated_at: string | null }[]).map((k) => [k.channel_session_id, k.number_activated_at]));
  const inboxes = numerados.map((c) => {
    const desde = Date.parse(ativacao.get(c.id) ?? c.created_at);
    const idade = Number.isFinite(desde) ? Math.max(0, Math.floor((Date.now() - desde) / 86_400_000)) : 0;
    const dele = hojeDe(c.id);
    const ultimos = [...dele].sort((a, b) => (b.last_attempt_at ?? b.sent_at ?? "").localeCompare(a.last_attempt_at ?? a.sent_at ?? ""));
    return {
      id: c.id,
      numero: c.numero,
      telefone: c.phone_number,
      nome: c.display_name,
      conectado: c.status === "WORKING",
      idade_dias: idade,
      meta_recomendada: metaRecomendada(idade),
      enviados_hoje: dele.filter((d) => d.status === "sending" || (JA_SAIU.has(d.status) && d.sent_at && Date.parse(d.sent_at) >= inicioDoDia)).length,
      pausado_por_falhas: numeroDevePausar(ultimos.map((r) => ({ status: r.status, erro: r.last_error_code }))),
    };
  });

  // Lead preso em outra campanha viva (pausada, agendada, em andamento) não pode entrar
  // numa nova: a tela conta só os LIVRES e mostra quantos estão presos — antes contava
  // todos, e a campanha nova falhava com "nenhum pode receber" sem dizer por quê.
  const presos = await contatosJaEmCampanha(db, org).catch(() => new Set<string>());
  const porTag = new Map<string, number>();
  const presosPorTag = new Map<string, number>();
  // As tags de cada contato livre: a tela soma vários nichos sem contar duas vezes
  // quem está em mais de um.
  const tagsPorContato: string[][] = [];
  const presosComTags: { id: string; tags: string[] }[] = [];
  // Quem já tem conversa no CRM não é lead frio: fica de fora da prospecção.
  const comConversa = new Set(conversas.linhas.map((c) => c.contact_id).filter((id): id is string => !!id));
  const jaConversaram: { id: string; tags: string[] }[] = [];
  for (const c of contatos.linhas) {
    const tags = c.tags ?? [];
    if (presos.has(c.id)) {
      for (const tag of tags) presosPorTag.set(tag, (presosPorTag.get(tag) ?? 0) + 1);
      if (tags.length > 0) presosComTags.push({ id: c.id, tags });
      continue;
    }
    if (comConversa.has(c.id)) {
      if (tags.length > 0) jaConversaram.push({ id: c.id, tags });
      continue;
    }
    if (tags.length > 0) tagsPorContato.push(tags);
    for (const tag of tags) porTag.set(tag, (porTag.get(tag) ?? 0) + 1);
  }
  const todasAsTags = new Set([...porTag.keys(), ...presosPorTag.keys()]);
  const listas = [...todasAsTags]
    .map((tag) => ({ tag, quantos: porTag.get(tag) ?? 0, presos: presosPorTag.get(tag) ?? 0 }))
    .sort((a, b) => b.quantos - a.quantos || b.presos - a.presos);

  type Linha = {
    id: string;
    name: string;
    status: string;
    metas_por_inbox: unknown;
    intervalo_min_segundos: number | null;
    intervalo_max_segundos: number | null;
    sem_janela: boolean;
    started_at: string | null;
    created_at: string;
    scheduled_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
    message_body: string | null;
  };
  const linhasDeCampanha = (campanhas.data ?? []) as Linha[];
  const base = {
    inboxes,
    listas,
    tags_por_contato: tagsPorContato,
    // Quem está preso em outra campanha ou já conversou (id + tags): a campanha nova exclui esses.
    presos: presosComTags,
    ja_conversaram: jaConversaram,
    // A leitura parou no teto de páginas: a contagem é parcial e a tela avisa.
    contagem_parcial: contatos.truncado || conversas.truncado,
  };
  if (linhasDeCampanha.length === 0) return ok({ ...base, campanha: null, campanhas: [] }, { requestId });

  const { data: linhas, error } = await db
    .from("campaign_recipients")
    .select("campaign_id, status, channel_session_id, sent_at, last_attempt_at, last_error_code")
    .eq("organization_id", org)
    .in("campaign_id", linhasDeCampanha.map((c) => c.id))
    .limit(50000);
  if (error) return fail("internal_error", error.message, 500, { requestId });
  type Dest = { campaign_id: string; status: string; channel_session_id: string | null; sent_at: string | null; last_attempt_at: string | null; last_error_code: string | null };
  const todos = (linhas ?? []) as Dest[];

  // Uma campanha com o andamento dela: totais e, por número, meta/hoje/falhas.
  const resumir = (linha: Linha) => {
    const destinatarios = todos.filter((d) => d.campaign_id === linha.id);
    const metas = lerMetas(linha.metas_por_inbox) ?? [];
    const porInbox = metas.map((m) => {
      const dele = destinatarios.filter((d) => d.channel_session_id === m.channel_session_id);
      const inbox = inboxes.find((i) => i.id === m.channel_session_id);
      return {
        id: m.channel_session_id,
        numero: inbox?.numero ?? null,
        nome: inbox?.nome ?? null,
        telefone: inbox?.telefone ?? null,
        conectado: inbox?.conectado ?? false,
        meta: m.meta,
        // Hoje = tudo o que o número já mandou no dia, em qualquer fila (é o que a meta conta).
        hoje: inbox?.enviados_hoje ?? 0,
        falhas: dele.filter((d) => d.status === "failed" && d.last_error_code !== "sem_whatsapp").length,
        sem_whatsapp: dele.filter((d) => d.last_error_code === "sem_whatsapp").length,
        pausado_por_falhas: inbox?.pausado_por_falhas ?? false,
        meta_recomendada: inbox?.meta_recomendada ?? null,
        tentativas_hoje: dele.filter((d) => (d.last_attempt_at && Date.parse(d.last_attempt_at) >= inicioDoDia) || (d.sent_at && Date.parse(d.sent_at) >= inicioDoDia)).length,
        total: dele.filter((d) => JA_SAIU.has(d.status)).length,
        // Já tratados por este número nesta campanha: saiu OU falhou (sem WhatsApp inclusive).
        processados: dele.filter((d) => JA_SAIU.has(d.status) || d.status === "failed").length,
      };
    });
    const contar = (f: (s: string) => boolean) => destinatarios.filter((d) => f(d.status)).length;
    return {
      id: linha.id,
      nome: linha.name,
      status: linha.status,
      criada_em: linha.created_at,
      agendada_para: linha.scheduled_at,
      iniciada_em: linha.started_at,
      encerrada_em: linha.completed_at ?? linha.cancelled_at,
      mensagem: (linha.message_body ?? "").slice(0, 280),
      intervalo_min: linha.intervalo_min_segundos,
      intervalo_max: linha.intervalo_max_segundos,
      sem_janela: linha.sem_janela,
      // Total = todos os leads da campanha, cancelados inclusive (28/11/2026: antes o
      // cancelado saía da conta, e campanha cancelada com 1 de 13 enviado mostrava 100%).
      total: destinatarios.length,
      // Já tratados (saiu ou falhou): é o que a porcentagem mede — antes era só "saiu",
      // e campanha que terminou com falhas/sem WhatsApp ficava parada em 35%, 80%...
      processados: contar((s) => JA_SAIU.has(s) || s === "failed"),
      cancelados: contar((s) => s === "cancelled"),
      enviados: contar((s) => JA_SAIU.has(s)),
      responderam: contar((s) => s === "replied"),
      pendentes: contar((s) => NA_FILA.has(s)),
      falhas: destinatarios.filter((d) => d.status === "failed" && d.last_error_code !== "sem_whatsapp").length,
      sem_whatsapp: destinatarios.filter((d) => d.last_error_code === "sem_whatsapp").length,
      por_inbox: porInbox,
    };
  };
  const lista = linhasDeCampanha.map(resumir);

  return ok(
    {
      ...base,
      // A mais recente (compatibilidade com quem lia só uma) e a lista inteira.
      campanha: lista[0] ?? null,
      campanhas: lista,
    },
    { requestId },
  );
}
