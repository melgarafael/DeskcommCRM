"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { Badge } from "@/components/ui/badge";
import { useModulosLigados } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { cobrancaDaMensagem } from "@/lib/messaging/ponteiro-da-cobranca";
import { formatCents } from "@/lib/money";
import type { Message } from "@/lib/types/messaging";

import { AcoesDaCobranca } from "./AcoesDaCobranca";
import { COR_DA_SITUACAO, FRASE_DO_MOTIVO, ROTULO_DA_SITUACAO, diaCivil, type CobrancaDaTela } from "./situacao";

/**
 * As cobranças do fio: id da PRIMEIRA mensagem de cada uma → a cobrança. A leitura
 * é filtrada pela conversa, então um ponteiro para cobrança de outra não acha nada.
 */
export function useCobrancasDoFio(conversationId: string | null, mensagens: readonly Message[]): ReadonlyMap<string, CobrancaDaTela> {
  const ligado = useModulosLigados().includes("link_de_pagamento");
  const primeiras = useMemo(() => {
    const vistas = new Map<string, Message>();
    for (const m of mensagens) {
      const id = cobrancaDaMensagem(m.metadata);
      if (!id) continue;
      const antes = vistas.get(id);
      if (!antes || m.created_at < antes.created_at) vistas.set(id, m);
    }
    return vistas;
  }, [mensagens]);

  const consulta = useQuery({
    // Os ids entram na chave: cobrança nova no fio (de qualquer pessoa) relê na hora.
    queryKey: ["cobrancas", "conversa", conversationId, [...primeiras.keys()].sort()],
    enabled: ligado && conversationId !== null && primeiras.size > 0,
    placeholderData: (antes, consultaAnterior) => (consultaAnterior?.queryKey[2] === conversationId ? antes : undefined),
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "pendente" || c.status === "criando") ? 20_000 : false),
    queryFn: async () =>
      (await apiClient.get<{ data: CobrancaDaTela[] }>(`/api/v1/pagamentos/cobrancas?conversation_id=${conversationId}&limit=100`)).data,
  });

  return useMemo(() => {
    const porMensagem = new Map<string, CobrancaDaTela>();
    for (const c of consulta.data ?? []) {
      const m = primeiras.get(c.id);
      if (m) porMensagem.set(m.id, c);
    }
    return porMensagem;
  }, [consulta.data, primeiras]);
}

/** A situação de agora, embaixo da mensagem que levou a cobrança. */
export function CartaoDaCobranca({ cobranca }: { cobranca: CobrancaDaTela }) {
  const t = useT();
  return (
    <div className="flex justify-end px-4 pb-1">
      <section
        aria-label={t("Cobrança")}
        data-testid="cartao-da-cobranca"
        data-situacao={cobranca.status}
        className="w-full max-w-sm min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-base tabular-nums">{formatCents(cobranca.valor_cents, cobranca.moeda)}</strong>
          <span className="flex flex-wrap gap-1">
            {cobranca.confirmacao_manual && <Badge variant="neutral">{t("Confirmação manual")}</Badge>}
            {cobranca.teste && <Badge variant="warning">{t("Teste")}</Badge>}
            <Badge variant={COR_DA_SITUACAO[cobranca.status]}>{t(ROTULO_DA_SITUACAO[cobranca.status])}</Badge>
          </span>
        </div>
        {cobranca.descricao && <p className="wrap-anywhere text-text-muted">{cobranca.descricao}</p>}
        <DetalheDaCobranca cobranca={cobranca} />
        <AcoesDaCobranca cobranca={cobranca} />
      </section>
    </div>
  );
}

/** A linha que explica a situação: até quando, quanto entrou, ou por que conferir. */
export function DetalheDaCobranca({ cobranca: c }: { cobranca: CobrancaDaTela }) {
  const t = useT();
  const pago = c.valor_pago_cents !== null && c.valor_pago_cents !== c.valor_cents ? formatCents(c.valor_pago_cents, c.moeda) : null;
  return (
    <>
      {c.status === "pendente" && c.vence_em && (
        <p className="text-xs text-text-muted">{t(c.valida_ate ? "Para pagar até {dia}. Depois encerra sozinha." : "Para pagar até {dia}").replace("{dia}", diaCivil(c.vence_em))}</p>
      )}
      {c.status === "pendente" && c.confirmacao_manual && <p className="text-xs text-text-muted">{t("Quando o dinheiro cair na conta, quem gerencia marca como paga.")}</p>}
      {c.conferir_motivo && <p className="text-xs text-warning-fg">{t(FRASE_DO_MOTIVO[c.conferir_motivo])}</p>}
      {c.status === "paga" && c.prova === "baixa_manual" && <p className="text-xs text-text-muted">{t("Marcada como paga pela equipe")}</p>}
      {c.valor_devolvido_cents ? <p className="text-xs text-warning-fg">{t("Devolvido {valor}").replace("{valor}", formatCents(c.valor_devolvido_cents, c.moeda))}</p> : null}
      {pago && <p className="text-xs text-text-muted">{t("Entrou {valor}").replace("{valor}", pago)}</p>}
    </>
  );
}
