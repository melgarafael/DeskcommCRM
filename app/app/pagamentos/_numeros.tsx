"use client";

import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Field } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { MOEDA_PADRAO, formatCents } from "@/lib/money";
import { PERIODOS_EM_DIAS, type AcertoDoAgente, type Numeros } from "@/lib/pagamentos/numeros";

type Grupo = Numeros & { id: string; nome: string };
interface Leitura {
  truncado: boolean;
  total: Numeros;
  pessoas: Grupo[];
  agentes: (Grupo & { acerto: AcertoDoAgente })[];
}
/** O recorte que um número abre na lista. */
export interface Recorte {
  dias: number;
  pagas?: boolean;
  de?: { tipo: "pessoa" | "agente"; id: string; nome: string };
}

const UNIDADES = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000]] as const;
function duracao(ms: number, idioma: string) {
  const [unidade, tamanho] = UNIDADES.find(([, n]) => ms >= n) ?? UNIDADES[2];
  return new Intl.NumberFormat(idioma, { style: "unit", unit: unidade, unitDisplay: "long", maximumFractionDigits: unidade === "minute" ? 0 : 1 }).format(Math.max(ms / tamanho, unidade === "minute" ? 1 : 0));
}

export function NumerosDosPagamentos({ dias, onDias, onAbrir }: { dias: number; onDias: (d: number) => void; onAbrir: (r: Recorte) => void }) {
  const t = useT();
  const idioma = useTagDeIdioma();
  const consulta = useQuery({
    queryKey: ["cobrancas", "numeros", dias],
    staleTime: 60_000,
    queryFn: async () => (await apiClient.get<{ data: Leitura }>(`/api/v1/pagamentos/numeros?dias=${dias}`)).data,
  });
  const dinheiro = (cents: number) => formatCents(cents, MOEDA_PADRAO);
  const porcento = (n: Numeros) => (n.enviadas === 0 ? "—" : new Intl.NumberFormat(idioma, { style: "percent" }).format(n.pagas / n.enviadas));
  const tempo = (n: Numeros) => (n.tempo_ate_pagar_ms === null ? "—" : duracao(n.tempo_ate_pagar_ms, idioma));
  const d = consulta.data;

  if (consulta.isPending) return <Skeleton className="h-40 w-full" />;
  if (!d) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-error-fg">{t("Não consegui ler os números.")}</p>
        <Button size="sm" variant="outline" onClick={() => void consulta.refetch()}>{t("Tentar de novo")}</Button>
      </div>
    );
  }
  const cartoes = [
    { id: "enviadas", rotulo: t("Enviadas"), valor: String(d.total.enviadas), pagas: false },
    { id: "pagas", rotulo: t("Pagas"), valor: String(d.total.pagas), pagas: true },
    { id: "porcento", rotulo: t("Das enviadas, foram pagas"), valor: porcento(d.total), pagas: true },
    { id: "dinheiro", rotulo: t("Recebido"), valor: dinheiro(d.total.recebido_cents), detalhe: t("de {valor} cobrados").replace("{valor}", dinheiro(d.total.cobrado_cents)), pagas: true },
    { id: "tempo", rotulo: t("Tempo até pagar"), valor: tempo(d.total), detalhe: t("Metade paga antes disso."), pagas: true },
  ];
  const grupos = [
    { tipo: "pessoa" as const, titulo: t("Por pessoa"), linhas: d.pessoas as (Grupo & { acerto?: AcertoDoAgente })[] },
    { tipo: "agente" as const, titulo: t("Pela IA"), linhas: d.agentes as (Grupo & { acerto?: AcertoDoAgente })[] },
  ].filter((g) => g.linhas.length > 0);

  return (
    <div className="space-y-4" data-testid="numeros-dos-pagamentos">
      <Field label={t("Cobranças criadas")} className="w-full sm:max-w-xs">
        <NativeSelect id="pagamentos-periodo" value={String(dias)} onChange={(e) => onDias(Number(e.target.value))}>
          {PERIODOS_EM_DIAS.map((n) => (
            <option key={n} value={n}>{t("Últimos {dias} dias").replace("{dias}", String(n))}</option>
          ))}
        </NativeSelect>
      </Field>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cartoes.map((c) => (
          <button
            key={c.id}
            type="button"
            data-numero={c.id}
            onClick={() => onAbrir({ dias, pagas: c.pagas })}
            className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-surface p-4 text-left hover:bg-muted last:max-lg:col-span-2"
          >
            <span className="text-xs text-text-muted">{c.rotulo}</span>
            <strong className="wrap-anywhere text-xl tabular-nums">{c.valor}</strong>
            {c.detalhe && <span className="text-xs text-text-muted">{c.detalhe}</span>}
          </button>
        ))}
      </div>
      {d.truncado && <p className="text-xs text-warning-fg">{t("Há cobranças demais neste período: os números contam só as mais recentes.")}</p>}
      {grupos.map((g) => (
        <section key={g.tipo} aria-label={g.titulo} className="space-y-2">
          <h2 className="text-sm font-semibold">{g.titulo}</h2>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {g.linhas.map((l) => (
              <li key={l.id} data-testid={`numeros-por-${g.tipo}`} className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="wrap-anywhere font-medium">{l.nome}</p>
                  {l.acerto && (
                    <p className="text-xs text-text-muted">
                      {t("De {pedidas} pedidas: {canceladas} canceladas, {devolvidas} devolvidas, {vencidas} vencidas e {recusadas} sugestões descartadas.")
                        .replace("{pedidas}", String(l.acerto.pedidas))
                        .replace("{canceladas}", String(l.acerto.canceladas))
                        .replace("{devolvidas}", String(l.acerto.devolvidas))
                        .replace("{vencidas}", String(l.acerto.vencidas))
                        .replace("{recusadas}", String(l.acerto.sugestoes_recusadas))}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums sm:justify-end">
                  <button type="button" className="underline underline-offset-4 pointer-coarse:min-h-11" onClick={() => onAbrir({ dias, de: { tipo: g.tipo, id: l.id, nome: l.nome } })}>
                    {t("{quantas} enviadas").replace("{quantas}", String(l.enviadas))}
                  </button>
                  <button type="button" className="underline underline-offset-4 pointer-coarse:min-h-11" onClick={() => onAbrir({ dias, pagas: true, de: { tipo: g.tipo, id: l.id, nome: l.nome } })}>
                    {t("{quantas} pagas").replace("{quantas}", String(l.pagas))} ({porcento(l)})
                  </button>
                  <span>{t("{recebido} de {cobrado}").replace("{recebido}", dinheiro(l.recebido_cents)).replace("{cobrado}", dinheiro(l.cobrado_cents))}</span>
                  <span className="text-text-muted">{tempo(l)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
