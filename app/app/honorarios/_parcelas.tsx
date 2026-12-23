"use client";
/**
 * Parcelas de um contrato de honorários — o calendário de pagamento.
 *
 * Pagar NÃO cria uma tabela de "pagamento" própria do módulo (DIRC "integrar"):
 * a rota cria um `financial_entries` do caixa núcleo e liga por
 * `financial_entry_id`. Por isso pagar pede uma CONTA, a mesma lista do
 * catálogo financeiro usada em Faturamento.
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useMoedaDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { Button } from "@/components/ui/button";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { MOEDA_PADRAO, formatCents, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

type Parcela = {
  id: string;
  contrato_id: string;
  numero: number;
  vencimento: string;
  valor_cents: number;
  /** A moeda da própria parcela (#3379): a da organização quando ela nasceu. */
  currency: string;
  financial_entry_id: string | null;
  status: "pendente" | "pago";
};

type Conta = { id: string; name: string };

export function Parcelas({
  contratoId,
  podeGerenciar,
}: {
  contratoId: string;
  podeGerenciar: boolean;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const qc = useQueryClient();
  const [contaId, setContaId] = useState("");

  const parcelas = useQuery({
    queryKey: ["honorarios", "parcelas", contratoId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Parcela[] }>(
          `/api/v1/honorarios/contratos/${contratoId}/parcelas`,
        )
      ).data,
  });

  const contas = useQuery({
    queryKey: ["financeiro", "catalogo", "contas"],
    queryFn: async () => (await apiClient.get<{ data: Conta[] }>("/api/v1/financeiro/catalogo/contas")).data,
    enabled: podeGerenciar,
  });

  const recarregar = () =>
    qc.invalidateQueries({ queryKey: ["honorarios", "parcelas", contratoId] });

  const criar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.post(`/api/v1/honorarios/contratos/${contratoId}/parcelas`, corpo),
    onSuccess: recarregar,
    onError: showApiError,
  });

  // Uma chave por (parcela, conta) enquanto o pagamento não termina: o segundo
  // clique, ou o retry depois de a rede cair, leva a MESMA chave e o servidor
  // devolve o recibo do primeiro em vez de lançar de novo no caixa.
  const chavesDoPagamento = useRef(new Map<string, string>());
  const chaveDoPagamento = (id: string) => {
    const alvo = `${id}:${contaId}`;
    let chave = chavesDoPagamento.current.get(alvo);
    if (!chave) {
      chave = randomId();
      chavesDoPagamento.current.set(alvo, chave);
    }
    return chave;
  };

  const pagar = useMutation({
    mutationFn: (id: string) =>
      apiClient.post(
        `/api/v1/honorarios/parcelas/${id}/pagar`,
        { account_id: contaId },
        { idempotencyKey: chaveDoPagamento(id) },
      ),
    onSuccess: (_resposta, id) => {
      chavesDoPagamento.current.delete(`${id}:${contaId}`);
      return recarregar();
    },
    onError: showApiError,
  });

  const lista = parcelas.data ?? [];
  const proximoNumero = lista.reduce((max, p) => Math.max(max, p.numero), 0) + 1;

  return (
    <section className="rounded-md border border-border p-3">
      <h2 className="mb-2 text-sm font-semibold">{t("Parcelas")}</h2>

      {podeGerenciar && parcelas.data ? (
        <FormularioDeParcela
          proximoNumero={proximoNumero}
          criando={criar.isPending}
          onCriar={(corpo, onSuccess) => criar.mutate(corpo, { onSuccess })}
        />
      ) : null}

      {podeGerenciar ? (
        <label className="mb-2 flex flex-col gap-1 text-xs text-text-muted">
          {t("Conta para receber o pagamento")}
          <select
            value={contaId}
            data-testid="parcela-conta"
            onChange={(e) => setContaId(e.target.value)}
            className="w-64 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
          >
            <option value="">{t("Escolha")}</option>
            {(contas.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {parcelas.isPending ? (
        <p role="status">{t("Carregando…")}</p>
      ) : !parcelas.data ? (
        <Button type="button" onClick={() => void parcelas.refetch()} disabled={parcelas.isFetching}>
          {t("Tentar novamente")}
        </Button>
      ) : lista.length === 0 ? (
        <p className="text-sm text-text-muted">{t("Nenhuma parcela ainda.")}</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {lista.map((p) => (
              <tr key={p.id} className="border-b border-border/60" data-testid={`parcela-${p.id}`}>
                <td className="py-1 text-text-muted">#{p.numero}</td>
                <td className="py-1">{new Date(p.vencimento).toLocaleDateString(tagDoIdioma, { timeZone: "UTC" })}</td>
                <td className="py-1 text-right tabular-nums">
                  {formatCents(p.valor_cents, p.currency)}
                </td>
                <td className="py-1 text-right text-xs text-text-muted">
                  {p.status === "pago" ? t("pago") : t("pendente")}
                </td>
                <td className="w-24 py-1 text-right">
                  {podeGerenciar && p.status === "pendente" ? (
                    <button
                      type="button"
                      disabled={!contaId || pagar.isPending}
                      onClick={() => pagar.mutate(p.id)}
                      className="text-xs text-accent disabled:opacity-50"
                      data-testid={`pagar-parcela-${p.id}`}
                    >
                      {t("Pagar")}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function FormularioDeParcela({
  proximoNumero,
  criando,
  onCriar,
}: {
  proximoNumero: number;
  criando: boolean;
  onCriar: (corpo: Record<string, unknown>, onSuccess: () => void) => void;
}) {
  const t = useT();
  const [numeroManual, setNumeroManual] = useState<string | null>(null);
  const numero = numeroManual ?? String(proximoNumero);
  const [vencimento, setVencimento] = useState("");
  const [valor, setValor] = useState("");

  // A moeda da organização é a régua do valor digitado (#3367): em dólar `1,300`
  // é mil e trezentos. O leitor de sessão é a mesma coluna
  // (`organizations.currency`) que `moedaDaOrganizacao` lê no servidor para
  // GRAVAR a parcela (#3379) — a régua de quem digita e a unidade da linha são a
  // mesma, senão o número sai certo e o rótulo errado.
  const moeda = useMoedaDaOrgAtiva() ?? MOEDA_PADRAO;
  const cents = parseReaisToCents(valor, moeda);
  const pode = !criando && Number(numero) > 0 && vencimento !== "" && cents !== null;

  return (
    <form
      className="mb-3 flex flex-wrap items-end gap-2 border-b border-border pb-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pode) return;
        onCriar({ numero: Number(numero), vencimento, valor_cents: cents }, () => {
          setNumeroManual(null);
          setVencimento("");
          setValor("");
        });
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("Número")}
        <input
          value={numero}
          type="number"
          min={1}
          data-testid="parcela-numero"
          disabled={criando}
          onChange={(e) => setNumeroManual(e.target.value)}
          className="w-16 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        />
      </label>

      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("Vencimento")}
        <input
          type="date"
          value={vencimento}
          data-testid="parcela-vencimento"
          disabled={criando}
          onChange={(e) => setVencimento(e.target.value)}
          className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        />
      </label>

      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("Valor")}
        <input
          value={valor}
          inputMode="decimal"
          placeholder="0,00"
          data-testid="parcela-valor"
          disabled={criando}
          onChange={(e) => setValor(e.target.value)}
          className="w-28 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        />
      </label>

      <Button type="submit" disabled={!pode} data-testid="criar-parcela">
        {t("Adicionar parcela")}
      </Button>
    </form>
  );
}
