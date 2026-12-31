"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { CopiarLinkDeIndicacao } from "@/components/cobranca/CopiarLinkDeIndicacao";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { formatadorDeData } from "@/lib/cobranca/fuso";
import {
  agruparPorIndicadora,
  linkDeIndicacao,
  type IndicacaoDaLista,
  type RepasseDaIndicacao,
  type RepassesDaIndicadora,
} from "@/lib/cobranca/indicacao";
import { MOEDAS } from "@/lib/cobranca/vocabulario";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { formatCents, parseReaisToCents } from "@/lib/money";

import { FormularioDoPercentualDeIndicacao } from "./_percentual-de-comissao";

function decimal(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function FormularioDeRepasse({
  grupo,
  competenciaAtual,
  hoje,
  idioma,
}: {
  grupo: RepassesDaIndicadora;
  competenciaAtual: string;
  hoje: string;
  idioma: Idioma;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const primeiraMoeda = grupo.aPagar[0]?.moeda ?? grupo.repasses[0]?.moeda ?? "BRL";
  const [competencia, setCompetencia] = useState(competenciaAtual);
  const [moeda, setMoeda] = useState(primeiraMoeda);
  const [valor, setValor] = useState(() => {
    const devida = grupo.aPagar.find((r) => r.moeda === primeiraMoeda);
    return devida ? decimal(devida.comissaoCents) : "";
  });
  const [pagoEm, setPagoEm] = useState(hoje);
  const [ocupado, setOcupado] = useState(false);
  const jaPago = grupo.repasses.find(
    (r) => r.estornadoEm === null && r.competencia === competencia && r.moeda === moeda,
  );

  function trocarMoeda(nova: string) {
    setMoeda(nova);
    const devida = grupo.aPagar.find((r) => r.moeda === nova);
    setValor(devida ? decimal(devida.comissaoCents) : "");
  }

  async function marcar(e: FormEvent) {
    e.preventDefault();
    const valorCents = parseReaisToCents(valor, moeda);
    if (valorCents === null || valorCents <= 0) {
      toast.error(t("Informe um valor maior que zero."));
      return;
    }
    setOcupado(true);
    try {
      await apiClient.post("/api/v1/admin/cobranca/indicacoes/repasses", {
        indicador_organization_id: grupo.indicadora.id,
        competencia,
        valor_cents: valorCents,
        moeda,
        pago_em: pagoEm,
      });
      toast.success(t("Repasse registrado."));
      router.refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  const base = grupo.indicadora.id;
  return (
    <div className="space-y-1">
      <form
        onSubmit={(e) => void marcar(e)}
        className="grid gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
        aria-label={t("Marcar repasse como pago")}
      >
        <div className="space-y-1">
          <Label htmlFor={`competencia-${base}`}>{t("Mês de referência")}</Label>
          <Input
            id={`competencia-${base}`}
            type="month"
            value={competencia}
            onChange={(e) => setCompetencia(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`valor-${base}`}>{t("Valor pago")}</Label>
          <Input
            id={`valor-${base}`}
            inputMode="decimal"
            value={valor}
            onChange={(e) => setValor(e.target.value)}
            placeholder="0,00"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`moeda-${base}`}>{t("Moeda")}</Label>
          <select
            id={`moeda-${base}`}
            value={moeda}
            onChange={(e) => trocarMoeda(e.target.value)}
            className="h-9 w-full rounded-md border px-2 text-sm"
          >
            {MOEDAS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`pago-em-${base}`}>{t("Data do pagamento")}</Label>
          <Input
            id={`pago-em-${base}`}
            type="date"
            value={pagoEm}
            onChange={(e) => setPagoEm(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={ocupado || jaPago !== undefined}>
          {jaPago ? t("Mês já pago") : t("Marcar como pago")}
        </Button>
      </form>
      {jaPago ? (
        <p className="text-xs text-muted-foreground">
          {t("Este mês já foi marcado como pago nesta moeda; o registro não é duplicado.")}
        </p>
      ) : null}
    </div>
  );
}

function BotaoDeEstornar({ repasse, idioma }: { repasse: RepasseDaIndicacao; idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [ocupado, setOcupado] = useState(false);

  async function estornar() {
    setOcupado(true);
    try {
      await apiClient.patch("/api/v1/admin/cobranca/indicacoes/repasses", { id: repasse.id });
      toast.success(t("Repasse estornado."));
      router.refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <Button type="button" variant="outline" size="sm" disabled={ocupado} onClick={() => void estornar()}>
      {t("Estornar")}
    </Button>
  );
}

/**
 * A aba Indicações de /admin/cobranca: o percentual da comissão da INSTALAÇÃO
 * (campo «Comissão de indicação (%)», #6442), a indicadora, a indicada e o dono
 * de cada uma, se a assinatura está paga e a comissão, com o link da empresa
 * que indica. A saída 2 da #6464 acrescenta o "Marcar como pago" por indicadora
 * e mês: cada indicadora mostra o que está a pagar neste mês e o histórico do
 * que já foi repassado, com o total. Só é montada com a cobrança ligada (a
 * página responde 404 antes de chegar aqui).
 */
export function IndicacoesDaCobranca({
  indicacoes,
  repasses = [],
  hoje = "",
  competenciaAtual = "",
  base,
  idioma,
  percentualDeComissao = 20,
}: {
  indicacoes: IndicacaoDaLista[] | null;
  repasses?: RepasseDaIndicacao[] | null;
  hoje?: string;
  competenciaAtual?: string;
  base: string;
  idioma: Idioma;
  /** Percentual inteiro (0..100) em vigor na instalação; 20 quando não gravado. */
  percentualDeComissao?: number;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const data = formatadorDeData(idioma, null, { dateStyle: "short" });
  const lista = indicacoes ?? [];
  const grupos = agruparPorIndicadora(lista, repasses ?? []);
  const vazio = lista.length === 0 && grupos.length === 0;

  return (
    <div className="space-y-6">
      <FormularioDoPercentualDeIndicacao percentualInicial={percentualDeComissao} />
      {indicacoes === null ? (
        <p className="text-sm text-muted-foreground">{t("Não foi possível carregar as indicações agora.")}</p>
      ) : null}
      {lista.length > 0 ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {t("Cada linha é uma empresa que nasceu pelo link de outra. Quem revende confere antes de pagar.")}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">{t("Indicadora")}</th>
                  <th className="pr-4 font-medium">{t("Dono da indicadora")}</th>
                  <th className="pr-4 font-medium">{t("Indicada")}</th>
                  <th className="pr-4 font-medium">{t("Dono da indicada")}</th>
                  <th className="pr-4 font-medium">{t("Quando")}</th>
                  <th className="pr-4 font-medium">{t("Assinatura paga")}</th>
                  <th className="pr-4 font-medium">{t("Comissão")}</th>
                  <th className="font-medium">{t("Link da indicadora")}</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((linha) => {
                  const link = linkDeIndicacao(base, linha.indicadora.id);
                  const { comissao } = linha;
                  return (
                    <tr key={`${linha.indicadora.id}-${linha.indicada.id}`} className="border-t">
                      <td className="py-2 pr-4">{linha.indicadora.nome}</td>
                      <td className="pr-4">{linha.indicadora.dono.email ?? "—"}</td>
                      <td className="pr-4">{linha.indicada.nome}</td>
                      <td className="pr-4">{linha.indicada.dono.email ?? "—"}</td>
                      <td className="pr-4">{data.format(new Date(linha.em))}</td>
                      <td className="pr-4">{comissao ? (comissao.paga ? t("Sim") : t("Não")) : "—"}</td>
                      <td className="pr-4">{comissao ? formatCents(comissao.comissaoCents, comissao.moeda) : "—"}</td>
                      <td className="py-1">{link ? <CopiarLinkDeIndicacao link={link} /> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {vazio && indicacoes !== null ? (
        <p className="text-sm text-muted-foreground">{t("Nenhuma indicação registrada ainda.")}</p>
      ) : null}

      {grupos.length > 0 || (repasses === null && !vazio) ? (
        <section className="space-y-3" aria-label={t("Repasses por indicadora")}>
          <h2 className="text-base font-semibold">{t("Repasses por indicadora")}</h2>
          {repasses === null ? (
            <p className="text-sm text-muted-foreground">{t("Não foi possível carregar os repasses agora.")}</p>
          ) : null}
          {grupos.map((grupo) => {
            const pagosNesteMes = grupo.repasses.filter(
              (r) => r.estornadoEm === null && r.competencia === competenciaAtual,
            );
            // Um repasse vigente fecha o mês naquela moeda, como o botão "Mês já pago".
            const aPagar = grupo.aPagar
              .filter((r) => !pagosNesteMes.some((pago) => pago.moeda === r.moeda))
              .map((r) => formatCents(r.comissaoCents, r.moeda))
              .join(" · ");
            const pagoNesteMes = pagosNesteMes
              .map((r) => formatCents(r.valorCents, r.moeda))
              .join(" · ");
            const totalPago = grupo.totalPago.map((r) => formatCents(r.valorCents, r.moeda)).join(" · ");
            const chave = `${grupo.indicadora.id || "excluida"}-${grupo.indicadora.nome}`;
            return (
              <article key={chave} className="space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">{grupo.indicadora.nome}</h3>
                    <p className="text-xs text-muted-foreground">{grupo.indicadora.dono.email ?? "—"}</p>
                  </div>
                  <dl className="grid gap-1 text-right text-sm sm:grid-cols-3 sm:gap-4">
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("A pagar neste mês")}</dt>
                      <dd className="font-semibold">{aPagar || "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Já pago neste mês")}</dt>
                      <dd className="font-semibold">{pagoNesteMes || "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Total já pago")}</dt>
                      <dd className="font-semibold">{totalPago || "—"}</dd>
                    </div>
                  </dl>
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-medium">{t("Histórico de repasses")}</h4>
                  {grupo.repasses.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("Nenhum repasse registrado ainda.")}</p>
                  ) : (
                    <ul className="space-y-1 text-sm">
                      {grupo.repasses.map((repasse) => (
                        <li key={repasse.id} className="flex flex-wrap items-center gap-x-2">
                          <span className="font-medium">{repasse.competencia}</span>
                          <span>{formatCents(repasse.valorCents, repasse.moeda)}</span>
                          <span className="text-muted-foreground">
                            {t("Pago em")} {data.format(new Date(`${repasse.pagoEm}T12:00:00Z`))}
                          </span>
                          {repasse.estornadoEm === null ? (
                            <BotaoDeEstornar repasse={repasse} idioma={idioma} />
                          ) : (
                            <span className="text-xs font-medium text-muted-foreground">{t("Estornado")}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {grupo.indicadoraCadastrada && grupo.indicadora.id ? (
                  <FormularioDeRepasse
                    grupo={grupo}
                    competenciaAtual={competenciaAtual}
                    hoje={hoje}
                    idioma={idioma}
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("Indicadora excluída — o histórico continua visível.")}
                  </p>
                )}
              </article>
            );
          })}
        </section>
      ) : null}
    </div>
  );
}
