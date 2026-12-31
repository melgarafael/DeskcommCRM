"use client";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { useMinhasNaoLidas } from "@/hooks/inbox/useMinhasNaoLidas";
import { useT } from "@/hooks/i18n/useT";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { cn } from "@/lib/utils";

/**
 * Quantas conversas esperam uma PESSOA — o número ao lado de "Inbox" no menu.
 *
 * VERMELHO é a aba Fila: conversa sem dono em que o automático saiu de campo — a IA
 * passou a conversa para a equipe (cliente irritado, pedido de atendente,
 * reclamação) ou alguém a devolveu à fila. Medido numa loja (26/09/2026): a IA
 * passou duas conversas numa manhã e o dono só soube abrindo o Inbox e
 * procurando; pediu para "ver as transferências no menu".
 *
 * AMARELO é de quem está logado: conversas abertas dele com mensagem não lida.
 * Só aparece quando ninguém espera na Fila — um número por vez, e o cliente sem
 * dono vem antes. Com rodízio a Fila vive em zero, e sem o amarelo o menu não
 * avisava nada.
 *
 * ─── Um número, uma leitura (#4326, item 2) ─────────────────────────────────
 *
 * Ele lê a MESMA régua da aba Fila (`useConversationCounts`, sem filtros), mas
 * pede só ela: `{ somenteFila: true }` → `?somente=fila`. Sem isso o crachá
 * pagava, a cada 30 s e em toda tela, as outras cinco contagens, as duas pastas
 * de histórico e o mapa por setor — 12 consultas ao PostgREST para desenhar um
 * número (medido em `tests/unit/getuser-do-proxy-nao-faz-carga-fixa.test.ts`).
 */
export function ContadorDaFila({ compacto }: { compacto: boolean }) {
  const t = useT();
  const { activeOrg } = useAuth();
  // #5996 — o `<span>` do número NÃO entra no HTML do servidor nem no primeiro
  // render da hidratação: a contagem vem de react-query e só existe no cliente.
  // Quando a resposta chegava enquanto a página ainda era a do servidor, o React
  // comparava um HTML sem o nó com um render com ele (`Minified React error
  // #418`, `isText=false`) — a mesma família do #3736, que fechou as abas do
  // Inbox e deixou os contadores do menu abertos. `depoisDeMontar` é `false` no
  // servidor E no snapshot de servidor do cliente, então o primeiro render é
  // idêntico ao HTML por construção; o número entra na re-renderização seguinte.
  const depoisDeMontar = useDepoisDeMontar();
  const { data } = useConversationCounts(activeOrg?.orgId ?? null, {}, { somenteFila: true });
  const esperando = data?.fila ?? data?.unassigned ?? 0;
  // Com gente na Fila o amarelo não é desenhado, então nem é pedido.
  const { data: minhas } = useMinhasNaoLidas(activeOrg?.orgId ?? null, {}, data !== undefined && !esperando);
  const naoLidas = esperando ? 0 : (minhas ?? 0);
  const numero = esperando || naoLidas;
  if (!depoisDeMontar || !numero) return null;
  const rotulo = esperando
    ? esperando === 1
      ? t("1 conversa esperando uma pessoa")
      : `${esperando} ${t("conversas esperando uma pessoa")}`
    : naoLidas === 1
      ? t("1 conversa sua não lida")
      : `${naoLidas} ${t("conversas suas não lidas")}`;
  return (
    <span
      data-testid={esperando ? "contador-da-fila" : "contador-de-nao-lidas"}
      aria-label={rotulo}
      title={rotulo}
      className={cn(
        "rounded-full text-[10px] font-semibold leading-none tabular-nums",
        esperando ? "bg-red-600 text-white" : "bg-amber-400 text-black",
        compacto ? "absolute top-1 right-1 h-2 w-2" : "ml-auto px-1.5 py-0.5",
      )}
    >
      {compacto ? null : numero}
    </span>
  );
}
