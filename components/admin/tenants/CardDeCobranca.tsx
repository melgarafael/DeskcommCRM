"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { CopiarLinkDePagamento } from "@/components/admin/cobranca/CopiarLinkDePagamento";
import { EnviarLinkPorEmail } from "@/components/admin/cobranca/EnviarLinkPorEmail";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { documentoDoPagador } from "@/lib/cobranca/documento";
import { formatadorDeData } from "@/lib/cobranca/fuso";
import { ROTULO_DO_ESTADO } from "@/lib/cobranca/rotulos";
import type { EstadoDaAssinatura } from "@/lib/cobranca/vocabulario";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

export interface PlanoDoCard {
  id: string;
  nome: string;
  arquivado_em: string | null;
}

export interface AssinaturaDoCard {
  plano_id: string;
  estado: EstadoDaAssinatura;
  trial_ate: string | null;
  prazo_extra_ate: string | null;
  provedor: string | null;
  plano_agendado_id: string | null;
  proximo_vencimento: string | null;
  /** Dia do último pagamento manual (`YYYY-MM-DD`); a rota o grava junto da trilha. */
  pagamento_manual_em: string | null;
}

/** `YYYY-MM-DD` do campo de data → fim daquele dia no fuso de quem clicou, em ISO UTC. */
export function fimDoDia(dia: string): string {
  return new Date(`${dia}T23:59:59`).toISOString();
}

/** A frase de cada recurso que passa do plano; `{n}` é quanto remover. */
export const FRASE_DO_EXCEDENTE = {
  assentos: "Revogue o acesso de {n} pessoa(s) em Equipe.",
  canais: "Exclua {n} número(s) em Conexões.",
} as const;
type RecursoExcedente = keyof typeof FRASE_DO_EXCEDENTE;

/**
 * D-4 (spec da cobrança §7e): o 409 `plan_limit_reached` da troca/atribuição
 * traz `details.excedente = { assentos?, canais? }` (Task 25). A tela mostra o
 * que remover, recurso a recurso. Lista vazia = não é esse erro, ou veio sem
 * número — o chamador segue pelo toast de sempre.
 */
export function oQueRemover(err: unknown): Array<{ recurso: RecursoExcedente; n: number }> {
  if (!(err instanceof ApiError) || err.code !== "plan_limit_reached") return [];
  const excedente = err.details?.excedente;
  if (typeof excedente !== "object" || excedente === null) return [];
  return (Object.keys(FRASE_DO_EXCEDENTE) as RecursoExcedente[]).flatMap((recurso) => {
    const n = (excedente as Record<string, unknown>)[recurso];
    return typeof n === "number" && n > 0 ? [{ recurso, n }] : [];
  });
}

/**
 * O card Cobrança do painel da empresa (spec da cobrança §7g, §9). Só é montado
 * com a chave ligada (a página decide). Cada botão é uma rota do dono; a rota
 * é quem recusa (plano de outro intervalo, teste vencido, uso acima do plano) e
 * a frase dela vira o aviso. Depois de cada ação a página relê o servidor.
 */
export function CardDeCobranca({
  orgId,
  planos,
  assinatura,
  suspensaPorCobranca,
  rotuloAntigo,
  pedeDocumento = false,
  documentoDoCadastro = null,
  podeEnviarPorEmail = false,
}: {
  orgId: string;
  planos: readonly PlanoDoCard[];
  assinatura: AssinaturaDoCard | null;
  suspensaPorCobranca: boolean;
  rotuloAntigo: string | null;
  /** O link vai criar o cliente no Asaas: o documento de quem paga é obrigatório. */
  pedeDocumento?: boolean;
  /** CNPJ do cadastro, já conferido e sem máscara: pré-preenche o documento. */
  documentoDoCadastro?: string | null;
  /** Há envio de e-mail configurado E a empresa tem administrador com e-mail. */
  podeEnviarPorEmail?: boolean;
}) {
  const t = useT();
  const idioma = useIdioma();
  const router = useRouter();
  const queryClient = useQueryClient();
  const ativos = planos.filter((p) => p.arquivado_em === null);
  const [escolhido, setEscolhido] = useState(ativos[0]?.id ?? "");
  const [prazo, setPrazo] = useState("");
  const [valor, setValor] = useState("");
  const [diaPago, setDiaPago] = useState("");
  const [referencia, setReferencia] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [remover, setRemover] = useState<ReturnType<typeof oQueRemover>>([]);
  const [documento, setDocumento] = useState(documentoDoCadastro ?? "");
  const [link, setLink] = useState<string | null>(null);
  const centavos = Math.round(Number(valor.replace(",", ".")) * 100);
  const valorValido = Number.isFinite(centavos) && centavos >= 1;
  const documentoNormalizado = documentoDoPagador(documento);
  const documentoErrado = documento.trim() !== "" && documentoNormalizado === null;
  const base = `/api/v1/admin/tenants/${orgId}/assinatura`;
  const data = new Intl.DateTimeFormat(idioma, { dateStyle: "short" });
  // A rota manual grava `pago_em` como meia-noite UTC: o dia do calendário é o
  // dia UTC, não o que sobra ao cortar o instante no fuso do navegador (#5613).
  const dataDoPagamentoManual = formatadorDeData(idioma, "UTC", { dateStyle: "short" });
  const nomeDoPlano = (id: string) => planos.find((p) => p.id === id)?.nome ?? "—";

  async function agir(acao: () => Promise<unknown>, sucesso: string | ((resultado: unknown) => string)) {
    setOcupado(true);
    setRemover([]);
    try {
      const resultado = await acao();
      // Toda ação do card pode matar o link aberto (a troca no teste o expira no provedor).
      setLink(null);
      toast.success(typeof sucesso === "string" ? sucesso : sucesso(resultado));
      router.refresh();
      // O refresh só renova o servidor; ações e banner leem o cache do react-query.
      await queryClient.invalidateQueries({ queryKey: ["admin", "tenant", orgId] });
    } catch (err) {
      const lista = oQueRemover(err);
      if (lista.length > 0) setRemover(lista);
      else showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  /**
   * Pagamento recebido fora de provedor (#5430). A rota do dono é quem decide:
   * sem provedor, ativa até o fim do período pago e grava a trilha; com
   * provedor, recusa com 409 (quem confirma é o provedor).
   */
  async function registrarPagamento() {
    await agir(
      () =>
        apiClient.post<{ data: { periodo_fim: string } }>(`${base}/pagamento`, {
          valor_cents: centavos,
          pago_em: diaPago,
          ...(referencia.trim() === "" ? {} : { referencia: referencia.trim() }),
        }),
      (r) => {
        const fim = (r as { data?: { periodo_fim?: string } } | null)?.data?.periodo_fim;
        return fim
          ? t("Pagamento registrado. A assinatura vale até {data}.").replace("{data}", dataDoPagamentoManual.format(new Date(fim)))
          : t("Pagamento registrado.");
      },
    );
    setValor("");
    setReferencia("");
  }

  // Fora do `agir`: o toast não entrega o link, e o dono precisa dele na tela para mandar à empresa.
  async function gerarLink() {
    setOcupado(true);
    try {
      const r = await apiClient.post<{ data: { url: string } }>(
        `${base}/checkout`,
        pedeDocumento && documentoNormalizado !== null ? { documento: documentoNormalizado } : {},
      );
      setLink(r.data.url);
      router.refresh();
      await queryClient.invalidateQueries({ queryKey: ["admin", "tenant", orgId] });
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <Card className="space-y-4 p-6" aria-labelledby="cobranca-do-tenant">
      <h2 id="cobranca-do-tenant" className="text-base font-semibold">{t("Cobrança")}</h2>
      {suspensaPorCobranca && (
        <p role="status" className="text-sm text-warning-fg">
          {t("Suspensa por falta de pagamento. Dar prazo ou tornar isenta a reativa na hora.")}
        </p>
      )}
      {assinatura ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t("Plano")}</dt>
          <dd>{nomeDoPlano(assinatura.plano_id)}</dd>
          {assinatura.plano_agendado_id && (
            <>
              <dt className="text-muted-foreground">{t("Novo plano")}</dt>
              <dd>
                {nomeDoPlano(assinatura.plano_agendado_id)}
                {assinatura.proximo_vencimento && `, ${t("a partir de")} ${data.format(new Date(assinatura.proximo_vencimento))}`}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">{t("Situação")}</dt>
          <dd>{t(ROTULO_DO_ESTADO[assinatura.estado])}</dd>
          {assinatura.estado === "trial" && assinatura.trial_ate && (
            <>
              <dt className="text-muted-foreground">{t("Teste grátis até")}</dt>
              <dd>{data.format(new Date(assinatura.trial_ate))}</dd>
            </>
          )}
          {assinatura.estado !== "trial" &&
            assinatura.provedor === null &&
            assinatura.pagamento_manual_em !== null &&
            assinatura.proximo_vencimento && (
              <>
                <dt className="text-muted-foreground">{t("Pago até")}</dt>
                <dd>{dataDoPagamentoManual.format(new Date(assinatura.proximo_vencimento))}</dd>
              </>
            )}
          {assinatura.prazo_extra_ate && (
            <>
              <dt className="text-muted-foreground">{t("Prazo extra até")}</dt>
              <dd>{data.format(new Date(assinatura.prazo_extra_ate))}</dd>
            </>
          )}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{t("Isenta: não paga e não tem limites.")}</p>
      )}
      {rotuloAntigo && (
        <p className="text-xs text-muted-foreground">
          {t("Rótulo antigo:")} {rotuloAntigo}
        </p>
      )}

      {assinatura && assinatura.estado !== "ativa" && (
        <div className="space-y-2">
          {pedeDocumento && (
            <div className="space-y-1">
              <Label htmlFor="documento-do-pagador">{t("CPF ou CNPJ de quem paga")}</Label>
              <Input
                id="documento-do-pagador"
                className="max-w-xs"
                autoComplete="off"
                value={documento}
                onChange={(e) => setDocumento(e.target.value)}
                aria-invalid={documentoErrado}
                aria-describedby="documento-do-pagador-ajuda"
              />
              <p id="documento-do-pagador-ajuda" className="text-xs text-muted-foreground">
                {documentoErrado
                  ? t("Confira o CPF ou CNPJ: os dígitos não batem.")
                  : t("Vai direto para o Asaas, que emite a cobrança neste documento; não fica guardado neste sistema.")}
              </p>
            </div>
          )}
          <Button
            variant="outline"
            disabled={ocupado || (pedeDocumento && documentoNormalizado === null)}
            onClick={() => void gerarLink()}
          >
            {t("Gerar link de pagamento")}
          </Button>
          {link && (
            <div className="space-y-1">
              <Label htmlFor="link-de-pagamento">{t("Link de pagamento")}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input id="link-de-pagamento" className="max-w-md" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
                <CopiarLinkDePagamento link={link} />
                {podeEnviarPorEmail && <EnviarLinkPorEmail orgId={orgId} />}
              </div>
              <p className="text-xs text-muted-foreground">{t("Mande para a empresa. Se o link expirar, gere de novo.")}</p>
            </div>
          )}
        </div>
      )}

      {remover.length > 0 && (
        <div role="alert" className="rounded-md border p-3 text-sm text-warning-fg">
          <p className="font-medium">{t("O uso atual não cabe no plano escolhido. Para trocar, primeiro:")}</p>
          <ul className="mt-1 list-disc pl-5">
            {remover.map(({ recurso, n }) => (
              <li key={recurso}>{t(FRASE_DO_EXCEDENTE[recurso]).replace("{n}", String(n))}</li>
            ))}
          </ul>
        </div>
      )}

      {ativos.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t("Nenhum plano ativo para escolher.")}{" "}
          <a className="underline" href="/admin/cobranca">
            {t("Criar um plano em Cobrança")}
          </a>
        </p>
      )}

      {ativos.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="plano-da-empresa">{t("Plano da empresa")}</Label>
            <select
              id="plano-da-empresa"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={escolhido}
              onChange={(e) => setEscolhido(e.target.value)}
            >
              {ativos.map((p) => (
                <option key={p.id} value={p.id}>{p.nome}</option>
              ))}
            </select>
          </div>
          {assinatura ? (
            <Button
              disabled={ocupado || !escolhido}
              onClick={() =>
                agir(
                  () => apiClient.patch(base, { plano_id: escolhido }),
                  // `apiClient` devolve o envelope inteiro (`{ data }`, lib/api/client.ts), não o `data`.
                  (r) =>
                    t(
                      (r as { data?: { plano_agendado_id?: string | null } } | null)?.data?.plano_agendado_id
                        ? "Troca agendada: o novo plano vale a partir da próxima cobrança paga."
                        : "Plano trocado.",
                    ),
                )
              }
            >
              {t("Trocar plano")}
            </Button>
          ) : (
            <Button disabled={ocupado || !escolhido} onClick={() => agir(() => apiClient.post(base, { plano_id: escolhido }), t("Plano atribuído."))}>
              {t("Atribuir plano")}
            </Button>
          )}
        </div>
      )}

      {assinatura && assinatura.provedor === null && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            {t("Sem provedor conectado: registre a transferência ou o Pix que você recebeu. O acesso fica liberado até o fim do período pago.")}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="valor-do-pagamento">{t("Valor recebido")}</Label>
              <Input
                id="valor-do-pagamento"
                className="max-w-[10rem]"
                inputMode="decimal"
                autoComplete="off"
                value={valor}
                onChange={(e) => setValor(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dia-do-pagamento">{t("Dia do pagamento")}</Label>
              <Input id="dia-do-pagamento" type="date" value={diaPago} onChange={(e) => setDiaPago(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="referencia-do-pagamento">{t("Referência (opcional)")}</Label>
              <Input
                id="referencia-do-pagamento"
                className="max-w-[14rem]"
                autoComplete="off"
                value={referencia}
                onChange={(e) => setReferencia(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              disabled={ocupado || !valorValido || !diaPago}
              onClick={() => void registrarPagamento()}
            >
              {t("Registrar pagamento")}
            </Button>
          </div>
        </div>
      )}

      {(assinatura || suspensaPorCobranca) && (
        <div className="flex flex-wrap items-end gap-2">
          {assinatura && (
            <>
              <div className="space-y-1">
                <Label htmlFor="prazo-ate">{t("Dar prazo até")}</Label>
                <Input id="prazo-ate" type="date" value={prazo} onChange={(e) => setPrazo(e.target.value)} />
              </div>
              <Button
                variant="outline"
                disabled={ocupado || !prazo}
                onClick={() => agir(() => apiClient.post(`${base}/prazo`, { ate: fimDoDia(prazo) }), t("Prazo concedido."))}
              >
                {t("Dar prazo")}
              </Button>
            </>
          )}
          <Button variant="outline" disabled={ocupado} onClick={() => agir(() => apiClient.delete(base), t("A empresa agora é isenta."))}>
            {t("Tornar isenta")}
          </Button>
        </div>
      )}
    </Card>
  );
}
