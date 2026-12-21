"use client";

import { useCallback, useEffect, useRef } from "react";

import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { getOpenConversationId } from "@/hooks/notifications/OpenConversationContext";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { avatarUrlServivel } from "@/lib/notifications/avatar_url";
import { entregarAviso } from "@/lib/notifications/deliver";
import { shouldNotifyInbound } from "@/lib/notifications/policy";
import { corpoDoAvisoDeMensagem } from "@/lib/notifications/push_payload";
import { syncPushSubscription } from "@/lib/notifications/push_client";
import { conteudoNaTelaBloqueadaWriteSchema, type ConteudoNaTelaBloqueada } from "@/lib/schemas/settings";

function tabFocused(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}

/** postgres_changes entrega `{ new }`; alguns mocks aninham em `payload`. */
function rowFromRealtime(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as {
    tipo?: unknown;
    new?: unknown;
    record?: unknown;
    payload?: { new?: unknown };
  };
  if (p.tipo === "reassinado") return null;
  const raw = p.new ?? p.record ?? p.payload?.new;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}


/**
 * ⚠️ POR QUE ESTA LEITURA PASSA PELA ROTA, E NÃO PELO SUPABASE DO BROWSER.
 *
 * Este bloco JÁ FOI um `createClient().from("contacts").select(...)`, e era o
 * defeito da issue #376: o client do browser não enxerga a sessão (o cookie é
 * httpOnly — o mecanismo inteiro está em `lib/supabase/browser.ts`), então o
 * select saía como `anon`, e a RLS de `contacts` filtra por
 * `organization_id`/membro da organização. Anônimo não é membro de nada: a
 * resposta é ZERO LINHAS, sem erro e sem exceção. Como o código só lia `data`,
 * `nomeDoContato(null)` devolvia `null` em silêncio e TODO aviso de mensagem
 * caía no literal "Nova mensagem" — o nome de quem escreveu nunca aparecia.
 *
 * Não é um caso de "faltou checar `error`": não havia erro para checar. Zero
 * linhas é um resultado legítimo da RLS, indistinguível de "contato sem nome"
 * para quem lê só o corpo da resposta. A diferença que conserta isto é QUEM
 * pergunta: a rota `/api/v1/contacts/[id]` autentica no servidor, com a sessão
 * de verdade, e já é o caminho usado pela busca de avatar logo abaixo — que
 * sempre funcionou justamente por isso.
 *
 * A lição vale para o resto do arquivo: no browser, leitura de dado de
 * organização não se faz com o client anônimo. Se um dia isto voltar a ser
 * supabase-js aqui, a regressão é muda.
 */
async function contatoDaRota(contactId: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await fetch(`/api/v1/contacts/${contactId}`, { credentials: "include" });
    if (!r.ok) return null;
    const json = (await r.json()) as { data?: unknown };
    const dado = json.data;
    if (!dado || typeof dado !== "object" || Array.isArray(dado)) return null;
    return dado as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function contactNotifyBits(contactId: string): Promise<{
  title: string;
  icon?: string;
  /** Spec 21, caminho 1: pessoal não entrega aviso — a linha já traz a marca. */
  pessoal: boolean;
}> {
  const row = await contatoDaRota(contactId);
  const pessoal = (row as { is_personal?: boolean } | null)?.is_personal === true;
  const title = nomeDoContato(row as { display_name?: string | null; name?: string | null } | null) ?? "Nova mensagem";
  let icon: string | undefined;
  try {
    const r = await fetch(`/api/v1/contacts/${contactId}/avatar`, {
      credentials: "include",
      redirect: "follow",
    });
    icon = r.ok ? avatarUrlServivel(r.url, window.location.origin) : undefined;
  } catch {
    // sem foto: badge da marca
  }
  return { title, icon, pessoal };
}

async function contactIdFromRow(
  row: Record<string, unknown>,
  conversationId: string | null,
): Promise<string | null> {
  if (typeof row.contact_id === "string") return row.contact_id;
  if (!conversationId) return null;
  // Mesmo motivo de `contatoDaRota`: pelo client do browser este select voltava
  // vazio SEM erro, e a mensagem ficava sem nome. A rota autentica no servidor.
  try {
    const r = await fetch(`/api/v1/conversations/${conversationId}`, { credentials: "include" });
    if (!r.ok) return null;
    const json = (await r.json()) as { data?: { contact_id?: string | null } | null };
    const c = json.data;
    return typeof c?.contact_id === "string" ? c.contact_id : null;
  } catch {
    return null;
  }
}

/**
 * Esta pessoa deve ser avisada desta mensagem, e o que a bandeja do sistema
 * pode mostrar? A regra de quem recebe é a MESMA do push do servidor —
 * `lib/notifications/destinatarios-da-mensagem.ts` — e o conteúdo segue a
 * opção da empresa para a tela bloqueada; as duas coisas são decididas pela
 * rota, no servidor.
 *
 * Por que não decidir aqui com `GET /conversations/[id]` e o papel ativo: o
 * ramo "sem atendente, mas o contato tem negócio aberto com dono" depende de
 * `crm_leads`, e a RLS esconde de um `agent` (no modo de visibilidade padrão)
 * todo negócio de outro dono. Daqui, "não vejo negócio" e "não há negócio" são
 * a mesma resposta — e o atendente seria avisado justamente do cliente alheio.
 * O cabeçalho da rota tem o argumento inteiro.
 *
 * Só `avisar === false` cala. Rota fora do ar, 403, resposta sem o campo:
 * avisa, como antes da regra existir — um aviso a mais incomoda, um a menos
 * deixa cliente sem resposta. Já o conteúdo, sem resposta válida, fica oculto,
 * e o canal fica `unknown`: o aviso sai com a marca neutra.
 */
async function decisaoDoAviso(conversationId: string | null): Promise<{
  avisar: boolean;
  conteudo: ConteudoNaTelaBloqueada;
  canal: string;
  corPorCanal: boolean;
}> {
  const semResposta = {
    avisar: true,
    conteudo: "oculto" as const,
    canal: "unknown",
    // Sem resposta do servidor, o aviso sai NEUTRO: cor é o enfeite que a
    // empresa liga, e o silêncio de uma rota fora do ar não é permissão.
    corPorCanal: false,
  };
  if (!conversationId) return semResposta;
  try {
    const r = await fetch(`/api/v1/conversations/${conversationId}/aviso-de-mensagem`, {
      credentials: "include",
    });
    if (!r.ok) return semResposta;
    const json = (await r.json()) as {
      data?: { avisar?: unknown; conteudo?: unknown; canal?: unknown; cor_por_canal?: unknown } | null;
    };
    const conteudo = conteudoNaTelaBloqueadaWriteSchema.safeParse(json.data?.conteudo);
    return {
      avisar: json.data?.avisar !== false,
      conteudo: conteudo.success ? conteudo.data : "oculto",
      canal: typeof json.data?.canal === "string" ? json.data.canal : "unknown",
      // `!== false` e não `=== true`: um servidor anterior a esta versão não
      // manda o campo, e aí o aviso continua colorido como sempre foi.
      corPorCanal: json.data?.cor_por_canal !== false,
    };
  } catch {
    return semResposta;
  }
}

export function useInboundMessageAlerts(): void {
  const orgId = useActiveOrg()?.orgId ?? null;

  // ⚠️ O `onChange` é estável (`useCallback(..., [])`) e o canal pode entregar
  // uma linha da assinatura ANTERIOR logo depois da troca de organização: ela
  // ainda chega no callback quando a sessão já está na organização nova, e
  // perguntar pela conversa da outra organização dá 404 por desenho (quem não
  // enxerga a conversa recebe 404), que o Chromium ecoa como `console.error`.
  // A ref entrega ao callback a organização ATIVA do render corrente sem trocar
  // a identidade do callback (trocar identidade faria o canal re-assinar).
  const orgAtivaRef = useRef<string | null>(orgId);

  useEffect(() => {
    orgAtivaRef.current = orgId;
    if (!orgId) return;
    void syncPushSubscription();
  }, [orgId]);

  const onChange = useCallback((payload: unknown) => {
    const row = rowFromRealtime(payload);
    if (!row) return;
    // Linha de outra organização (atraso na troca de assinatura): ignora antes
    // de qualquer pedido. Payload sem o campo (mocks/legado) segue o caminho
    // normal; a linha real de `messages` sempre traz `organization_id`.
    if (typeof row.organization_id === "string" && row.organization_id !== orgAtivaRef.current) {
      return;
    }
    const conversationId = typeof row.conversation_id === "string" ? row.conversation_id : null;
    const direction = typeof row.direction === "string" ? row.direction : null;
    if (
      !shouldNotifyInbound({
        direction,
        conversationId,
        openConversationId: getOpenConversationId(conversationId),
        tabFocused: tabFocused(),
        tipo: (payload as { tipo?: unknown }).tipo,
        // O acervo importado chega por INSERT nesta tabela igual a mensagem
        // nova (o push do servidor não sai — 0760 —, este aviso não passa pelo
        // banco e saía para cada linha antiga). A marca viaja na própria linha:
        // é a única coisa que distingue passado de agora aqui.
        metadata: row.metadata,
      })
    ) {
      return;
    }
    void (async () => {
      const { avisar, conteudo, canal, corPorCanal } = await decisaoDoAviso(conversationId);
      if (!avisar) return;
      const contactId = await contactIdFromRow(row, conversationId);
      const bits = contactId
        ? await contactNotifyBits(contactId)
        : { title: "Nova mensagem" as const, icon: undefined, pessoal: false };
      // Pessoal não avisa (spec 21, caminho 1): nem toast, nem push de tela —
      // o choke é aqui, antes do `entregarAviso`; `emit`/`sounds` não mudam.
      if (bits.pessoal) return;
      const { body, corpoSemPrevia } = corpoDoAvisoDeMensagem(
        typeof row.type === "string" ? row.type : "text",
        typeof row.body === "string" ? row.body : null,
      );
      entregarAviso({
        category: "message",
        kind: "message_inbound",
        title: bits.title,
        body,
        tag: conversationId ?? undefined,
        href: conversationId ? `/app/inbox?id=${conversationId}` : undefined,
        icon: bits.icon,
        corpoSemPrevia,
        canal,
        corPorCanal,
        conteudo,
      });
    })();
  }, []);

  useRealtimeChannel({
    name: orgId ? `alerts-messages-${orgId}` : "alerts-messages-disabled",
    postgresChanges: orgId
      ? {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `organization_id=eq.${orgId}`,
        }
      : undefined,
    onChange,
    enabled: !!orgId,
    pausarOculta: false,
  });
}
