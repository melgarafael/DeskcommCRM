"use client";

/**
 * NOTAS DO LEAD na lateral do Inbox (fork, decisão de 12/12).
 *
 * Todas as notas do lead/contato num lugar só, em qualquer conversa dele: as
 * desta conversa, as das conversas irmãs (outro número, outro canal, arquivada)
 * e as do negócio (resumo do 3C, integrações). Mais recentes primeiro.
 *
 * Só leitura. Criar e apagar nota continua no fio da conversa, como sempre.
 * Mora dentro do módulo "anotacoes" (logo abaixo de "Anotações do cliente"):
 * um módulo novo mexeria na preferência salva da lateral de cada pessoa.
 */
import { format } from "date-fns";
import { useMemo, useState } from "react";

import { useNotasDaConversaPublicadas, useNotasDoLead } from "@/hooks/inbox/useNotasDoLead";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { procedenciaDaNota } from "@/lib/conversas/notas-do-lead";
import { textoLegivelDeMencao } from "@/lib/notifications/mentions";

/** Quantas aparecem antes do "Ver todas". */
export const NOTAS_NO_PAINEL = 5;

interface ItemDoPainel {
  id: string;
  body: string;
  autor: string | null;
  quando: string;
  procedencia: string | null;
}

export function NotasDoLeadNoPainel({
  conversationId,
  podeLer,
  escopo = null,
}: {
  conversationId: string;
  podeLer: boolean;
  /** usuário:organização — trocar zera o cache das notas do lead. */
  escopo?: string | null;
}) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  // A MESMA fonte do fio: uma leitura por abertura, e as notas desta conversa
  // ao vivo quando o fio está montado (criar/apagar aparece aqui na hora).
  const doServidor = useNotasDoLead(conversationId, podeLer, escopo);
  const publicadas = useNotasDaConversaPublicadas(conversationId);
  const [todas, setTodas] = useState(false);

  const itens = useMemo<ItemDoPainel[]>(() => {
    if (!podeLer) return [];
    const destaConversa = publicadas
      ? publicadas.map((n) => ({ id: n.id, body: n.body, autor: n.created_by_name, quando: n.created_at, procedencia: null }))
      : doServidor
          .filter((n) => n.origem === "esta_conversa")
          .map((n) => ({ id: n.id, body: n.body, autor: n.created_by_name, quando: n.created_at, procedencia: null }));
    // Aqui entram TODAS as de fora, inclusive as de contatos relacionados
    // (com o nome do contato no rótulo): o fio pode não mostrá-las.
    const deFora = doServidor
      .filter((n) => n.origem !== "esta_conversa")
      .map((n) => ({ id: n.id, body: n.body, autor: n.created_by_name, quando: n.created_at, procedencia: procedenciaDaNota(n, t) }));
    return [...destaConversa, ...deFora]
      .filter((n) => n.body.trim() !== "")
      .sort((a, b) => new Date(b.quando).getTime() - new Date(a.quando).getTime());
  }, [doServidor, publicadas, t, podeLer]);

  if (itens.length === 0) return null;
  const visiveis = todas ? itens : itens.slice(0, NOTAS_NO_PAINEL);

  return (
    <section data-testid="inbox-notas-do-lead" className="mt-3 min-w-0">
      <h3 className="text-xs font-semibold text-text">{t("Notas do lead")}</h3>
      <ul className="mt-2 space-y-1.5">
        {visiveis.map((n) => (
          <li key={n.id} className="rounded-md border border-border p-2 text-xs" data-nota-do-lead>
            <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground wrap-anywhere">
              {n.procedencia ?? t("Nesta conversa")}
            </div>
            <p className="mt-0.5 line-clamp-6 whitespace-pre-line wrap-anywhere text-text">{textoLegivelDeMencao(n.body)}</p>
            <div className="mt-0.5 text-muted-foreground">
              {n.autor ?? t("Alguém")} · {format(new Date(n.quando), "dd/MM HH:mm", { locale: localeDaData })}
            </div>
          </li>
        ))}
      </ul>
      {itens.length > NOTAS_NO_PAINEL && (
        <button
          type="button"
          className="mt-1.5 text-xs text-accent underline-offset-2 hover:underline"
          onClick={() => setTodas((v) => !v)}
        >
          {todas ? t("Ver menos") : `${t("Ver todas")} (${itens.length})`}
        </button>
      )}
    </section>
  );
}
