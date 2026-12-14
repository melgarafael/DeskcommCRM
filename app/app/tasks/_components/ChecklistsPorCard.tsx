"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { ArrowsClockwise } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import type { ChecklistDoNegocio, ItemDoChecklist } from "@/lib/tarefas/checklist";
import type { CardComChecklist } from "@/lib/tarefas/checklists-por-card";

interface Props {
  /** `agent`+ — a mesma régua de escrita da rota que marca o item. */
  podeEditar: boolean;
  /**
   * Chamado depois de uma marcação bem-sucedida. A aba recarrega a LISTA de
   * tarefas com isto: o ✔ da lista e o do checklist são o mesmo `crm_tasks.status`,
   * mas a lista em memória tem a cópia antiga até alguém buscá-la de novo.
   */
  aoMudarItem?: () => void;
}

/**
 * A VISÃO "POR CARD" DA ABA TAREFAS (#4717, item 3).
 *
 * Cada negócio que recebeu uma cadência vira um grupo: as etapas na ORDEM do
 * plano, o progresso e o ✔ por item. A lista vem do servidor
 * (`/api/v1/tasks/checklists`), montada pela MESMA régua do painel do Inbox
 * (`lib/tarefas/checklist.ts`) — aqui não há conta de progresso.
 *
 * ═══ MARCAR AQUI É MARCAR LÁ ═══
 *
 * O clique chama a rota que já existia (`POST /leads/[id]/checklist/[tarefaId]`),
 * que grava `crm_tasks.status`. Não existe sincronização a fazer: o item É a
 * tarefa, e o servidor devolve a lista inteira recalculada — o que esta tela
 * desenha é o estado do card, não o que o clique achou que gravou.
 */
export function ChecklistsPorCard({ podeEditar, aoMudarItem }: Props) {
  const t = useT();
  const [cards, setCards] = useState<CardComChecklist[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [falhou, setFalhou] = useState(false);
  const [salvando, setSalvando] = useState<string | null>(null);

  const carregar = useCallback(async (signal?: AbortSignal) => {
    setCarregando(true);
    try {
      const res = await fetch("/api/v1/tasks/checklists", { signal });
      if (!res.ok) throw new Error(String(res.status));
      const corpo = (await res.json()) as { data?: { cards?: CardComChecklist[] } };
      setCards(corpo.data?.cards ?? []);
      setFalhou(false);
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setFalhou(true);
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    const controle = new AbortController();
    void carregar(controle.signal);
    return () => controle.abort();
  }, [carregar]);

  async function alternar(card: CardComChecklist, item: ItemDoChecklist) {
    if (!podeEditar || salvando) return;
    setSalvando(item.tarefa_id);
    try {
      const res = await fetch(`/api/v1/leads/${card.lead_id}/checklist/${item.tarefa_id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ concluido: !item.concluido }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const corpo = (await res.json()) as { data?: { checklist?: ChecklistDoNegocio } };
      const atualizado = corpo.data?.checklist;
      if (atualizado) {
        // O card é substituído pelo que o SERVIDOR devolveu; o resto da lista
        // fica como está.
        setCards((atuais) =>
          atuais.map((atual) =>
            atual.lead_id === card.lead_id ? { ...atual, checklist: atualizado } : atual,
          ),
        );
      }
      setFalhou(false);
      aoMudarItem?.();
    } catch {
      // Falha não vira "marcado": o grupo continua com o último estado que o
      // servidor confirmou e a tela diz que não conseguiu carregar.
      setFalhou(true);
    } finally {
      setSalvando(null);
    }
  }

  if (falhou) {
    return (
      <div
        className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center"
        data-testid="checklists-por-card-erro"
      >
        <p className="text-sm font-medium text-destructive">
          {t("Não foi possível carregar os checklists.")}
        </p>
        <Button variant="outline" size="sm" className="mt-3 text-xs" onClick={() => void carregar()}>
          {t("Tentar novamente")}
        </Button>
      </div>
    );
  }

  if (carregando) {
    return (
      <div className="space-y-3" aria-busy data-testid="checklists-por-card-carregando">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-lg border bg-card" />
        ))}
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <p
        className="rounded-xl border bg-card p-6 text-sm text-muted-foreground"
        data-testid="checklists-por-card-vazio"
      >
        {t(
          "Nenhum checklist por aqui ainda. Aplique um plano de tarefas a um negócio para acompanhar as etapas dele nesta visão.",
        )}
      </p>
    );
  }

  return (
    <div className="space-y-4" data-testid="checklists-por-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("Checklists por card")}</h2>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 text-xs"
          onClick={() => void carregar()}
          disabled={carregando}
        >
          <ArrowsClockwise size={14} aria-hidden />
          {t("Atualizar")}
        </Button>
      </div>

      {cards.map((card) => {
        const { checklist } = card;
        const titulo = card.negocio_titulo ?? t("Negócio sem título");
        return (
          <section
            key={card.lead_id}
            className="rounded-xl border bg-card p-4"
            data-testid={`checklist-card-${card.lead_id}`}
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <Link
                href={`/app/leads/${card.lead_id}/pagina`}
                className="min-w-0 truncate text-sm font-medium hover:underline"
              >
                {titulo}
              </Link>
              <span className="text-xs text-muted-foreground">
                {checklist.concluidos} {t("de")} {checklist.total}{" "}
                {checklist.total === 1 ? t("concluída") : t("concluídas")}
              </span>
            </div>

            <div
              className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={checklist.total}
              aria-valuenow={checklist.concluidos}
              aria-label={t("Progresso do checklist")}
            >
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{
                  width: `${checklist.total > 0 ? Math.round((checklist.concluidos / checklist.total) * 100) : 0}%`,
                }}
              />
            </div>

            <ul className="space-y-1">
              {checklist.itens.map((item) => (
                <li key={item.tarefa_id} className="flex items-start gap-2 text-sm">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={item.concluido}
                    aria-label={item.titulo}
                    disabled={!podeEditar || salvando === item.tarefa_id}
                    onClick={() => void alternar(card, item)}
                    className="mt-0.5 shrink-0 text-base leading-none disabled:opacity-60"
                  >
                    {item.concluido ? "✔" : "○"}
                  </button>
                  <span
                    className={cn(
                      "min-w-0 flex-1 wrap-anywhere",
                      item.concluido && "text-muted-foreground line-through",
                    )}
                  >
                    {item.titulo}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
