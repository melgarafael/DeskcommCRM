"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { AcoesDaCobranca } from "@/components/pagamentos/AcoesDaCobranca";
import { DetalheDaCobranca } from "@/components/pagamentos/CartaoDaCobranca";
import { COR_DA_SITUACAO, ROTULO_DA_SITUACAO, type CobrancaDaTela } from "@/components/pagamentos/situacao";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { dataEHoraCompletas } from "@/lib/i18n/hora-curta";
import { formatCents } from "@/lib/money";
import type { SituacaoDoRecebimento } from "@/lib/pagamentos/vocabulario";

import { NumerosDosPagamentos, type Recorte } from "./_numeros";

interface Pagina {
  data: CobrancaDaTela[];
  meta?: { has_more?: boolean; cursor?: string | null };
}
const FILTRO: readonly SituacaoDoRecebimento[] = ["a_conferir", "sugerida", "pendente", "paga", "estornada", "criando", "expirada", "cancelada"];

export function PagamentosDeClientes({ cobranca }: { cobranca: string | null }) {
  const t = useT();
  const locale = useLocaleDeData();
  const [situacao, setSituacao] = useState("");
  const [dias, setDias] = useState(30);
  // O recorte que um número abriu; nulo = a lista toda.
  const [recorte, setRecorte] = useState<Recorte | null>(null);
  // O cursor de cada página já visitada; a última posição é a atual.
  const [cursores, setCursores] = useState<(string | null)[]>([null]);
  const cursor = cursores.at(-1) ?? null;

  const consulta = useQuery({
    queryKey: ["cobrancas", "lista", cobranca, situacao, recorte, cursor],
    refetchInterval: (q) => (q.state.data?.data.some((c) => c.status === "criando" || c.status === "pendente") ? 30_000 : false),
    queryFn: () => {
      const q = new URLSearchParams({ limit: "50" });
      if (cobranca) q.set("id", cobranca);
      else if (recorte) {
        q.set("dias", String(recorte.dias));
        q.set("enviadas", "1");
        if (recorte.pagas) q.set("situacao", "paga");
        if (recorte.de) q.set(recorte.de.tipo, recorte.de.id);
      } else if (situacao) q.set("situacao", situacao);
      if (cursor) q.set("cursor", cursor);
      return apiClient.get<Pagina>(`/api/v1/pagamentos/cobrancas?${q}`);
    },
  });
  const linhas = consulta.data?.data ?? [];
  const quando = (c: CobrancaDaTela) =>
    (c.pago_em ? t("Paga em {quando}") : t("Criada em {quando}")).replace("{quando}", dataEHoraCompletas(c.pago_em ?? c.created_at, locale));

  return (
    <div className="flex flex-col gap-4">
      {cobranca ? (
        <Button asChild variant="outline" size="sm" className="w-fit">
          <Link href="/app/pagamentos">{t("Ver todas as cobranças")}</Link>
        </Button>
      ) : (
        <NumerosDosPagamentos
          dias={dias}
          onDias={(d) => {
            setDias(d);
            setRecorte((r) => (r ? { ...r, dias: d } : null));
            setCursores([null]);
          }}
          onAbrir={(r) => {
            setRecorte(r);
            setCursores([null]);
            document.getElementById("cobrancas")?.scrollIntoView({ block: "start" });
          }}
        />
      )}
      <div id="cobrancas" />
      {cobranca ? null : recorte ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="recorte-da-lista">
          <p className="text-sm">
            {(recorte.pagas ? t("Pagas, últimos {dias} dias") : t("Enviadas, últimos {dias} dias")).replace("{dias}", String(recorte.dias))}
            {recorte.de ? ` · ${recorte.de.nome}` : ""}
          </p>
          <Button size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => (setRecorte(null), setCursores([null]))}>{t("Ver todas")}</Button>
        </div>
      ) : (
        <Field label={t("Situação")} className="w-full sm:max-w-xs">
          <NativeSelect
            id="pagamentos-situacao"
            value={situacao}
            onChange={(e) => {
              setSituacao(e.target.value);
              setCursores([null]);
            }}
          >
            <option value="">{t("Todas")}</option>
            {FILTRO.map((s) => (
              <option key={s} value={s}>{t(ROTULO_DA_SITUACAO[s])}</option>
            ))}
          </NativeSelect>
        </Field>
      )}

      {consulta.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : consulta.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-error-fg">{t("Não consegui ler as cobranças.")}</p>
          <Button size="sm" variant="outline" onClick={() => void consulta.refetch()}>{t("Tentar de novo")}</Button>
        </div>
      ) : linhas.length === 0 ? (
        <p className="rounded-lg border border-border p-6 text-sm text-text-muted">
          {cobranca
            ? t("Cobrança não encontrada.")
            : situacao || recorte
              ? t("Nenhuma cobrança nesta situação.")
              : t("Nenhuma cobrança ainda. Abra uma conversa, toque no + ao lado da mensagem e escolha Cobrar.")}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border" data-testid="lista-de-cobrancas">
          {linhas.map((c) => (
            <li key={c.id} data-testid="linha-da-cobranca" data-situacao={c.status} className="flex flex-col gap-2 p-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="tabular-nums">{formatCents(c.valor_cents, c.moeda)}</strong>
                  <Badge variant={COR_DA_SITUACAO[c.status]}>{t(ROTULO_DA_SITUACAO[c.status])}</Badge>
                  {c.confirmacao_manual && <Badge variant="neutral">{t("Confirmação manual")}</Badge>}
                  {c.teste && <Badge variant="warning">{t("Teste")}</Badge>}
                </div>
                <p className="wrap-anywhere text-sm">
                  {c.contato ?? t("Contato apagado")}
                  {c.descricao ? ` · ${c.descricao}` : ""}
                </p>
                <DetalheDaCobranca cobranca={c} />
                <p className="text-xs text-text-muted">
                  {quando(c)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                <AcoesDaCobranca cobranca={c} />
                {c.conversation_id && (
                  <Button asChild size="sm" variant="ghost" className="pointer-coarse:min-h-11">
                    <Link href={`/app/inbox/${c.conversation_id}`}>{t("Abrir a conversa")}</Link>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <PaginacaoPorCursor
        pagina={cursores.length}
        temProxima={consulta.data?.meta?.has_more === true}
        carregando={consulta.isFetching}
        onPagina={(n) => setCursores((c) => c.slice(0, n))}
        onProxima={() => setCursores((c) => [...c, consulta.data?.meta?.cursor ?? null])}
      />
    </div>
  );
}
