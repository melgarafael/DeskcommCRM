"use client";

/**
 * Cartão "CONTATOS NOVOS" (#5627) com a conversão por anúncio e campanha
 * (#6316): quantos contatos chegaram, quantos viraram proposta, quantos
 * fecharam, quanto foi vendido e a taxa de conversão — no mesmo período e pelo
 * primeiro toque gravado no contato.
 *
 * A tela só APRESENTA: a conta mora em `lib/metrics/conversao-por-anuncio.ts`,
 * testada lá. O payload antigo (sem `conversao`) ainda é aceito e mostra a
 * tabela simples da #5627 — é o mesmo cartão, com as colunas novas só quando o
 * servidor manda o bloco calculado.
 *
 * Quem chegou sem anúncio (ou sem campanha) tem linha EXPLÍCITA e entra no
 * rodapé "Total": a soma das linhas tem de fechar com o total, e anúncio sem
 * venda aparece com zeros em vez de sumir.
 */
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useContatosNovos } from "@/hooks/metrics/useContatosNovos";
import type { LinhaDeAnuncio } from "@/lib/metrics/contatos-novos";
import type { TotaisDaConversao } from "@/lib/metrics/conversao-por-anuncio";
import type { JanelaDeMetricas } from "@/lib/metrics/periodo-do-desempenho";
import { formatValorDoNegocio } from "@/lib/money";
import { ErroDoPainel } from "./ErroDoPainel";

/** A mesma célula de número dos outros quadros: "Rótulo valor" no cartão do celular. */
const CELULA_DE_NUMERO =
  "text-right tabular-nums max-md:p-0 max-md:text-left max-md:before:mr-1 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]";

function rotuloDoAnuncio(
  linha: Pick<LinhaDeAnuncio, "ad_id" | "titulo">,
  t: (texto: string) => string,
): string {
  if (linha.titulo) return linha.titulo;
  if (linha.ad_id) return `${t("Anúncio")} ${linha.ad_id.slice(0, 8)}`;
  return t("Anúncio");
}

/** As colunas da tabela viram cartão no celular, como no ramo da #5627 abaixo. */
const LINHA_EM_CARTAO = "max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2";
const CELULA_DO_ROTULO = "font-medium max-md:col-span-2 max-md:p-0";

function CelulasDeConversao({
  linha,
  t,
  moeda,
  porcentagem,
}: {
  linha: TotaisDaConversao;
  t: (texto: string) => string;
  moeda: string;
  porcentagem: Intl.NumberFormat;
}) {
  return (
    <>
      <TableCell data-rotulo={t("Contatos")} className={CELULA_DE_NUMERO}>
        {linha.contatos}
      </TableCell>
      <TableCell data-rotulo={t("Propostas")} className={CELULA_DE_NUMERO}>
        {linha.propostas}
      </TableCell>
      <TableCell data-rotulo={t("Vendas")} className={CELULA_DE_NUMERO}>
        {linha.vendas}
      </TableCell>
      <TableCell data-rotulo={t("Valor vendido")} className={CELULA_DE_NUMERO}>
        {formatValorDoNegocio(linha.valor_fechado_centavos, moeda)}
      </TableCell>
      <TableCell data-rotulo={t("Taxa de conversão")} className={CELULA_DE_NUMERO}>
        {linha.taxa_conversao === null ? "—" : porcentagem.format(linha.taxa_conversao)}
      </TableCell>
    </>
  );
}

interface Props {
  janela: JanelaDeMetricas;
}

export function ContatosNovosPanel({ janela }: Props) {
  const t = useT();
  const tagDeIdioma = useTagDeIdioma();
  const { data, isLoading, isError, isFetching, refetch } = useContatosNovos(janela);

  if (janela === undefined || isLoading) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label={t("Contatos novos")}>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Contatos novos")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ErroDoPainel
            mensagem={t("Erro ao carregar os contatos novos.")}
            tentando={isFetching}
            onRetry={() => void refetch()}
          />
        </CardContent>
      </Card>
    );
  }

  const relatorio = data.data;
  const anuncios = relatorio.anuncios ?? [];
  const conversao = relatorio.conversao;
  const moeda = conversao?.moeda ?? "BRL";
  const porcentagem = new Intl.NumberFormat(tagDeIdioma, {
    style: "percent",
    maximumFractionDigits: 1,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("Contatos novos")} · {relatorio.total}
        </CardTitle>
        {conversao ? (
          <p className="text-sm text-muted-foreground">
            {t("Conversão por anúncio e campanha")}
          </p>
        ) : null}
      </CardHeader>
      <CardContent>
        {relatorio.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Nenhum contato novo no período.")}</p>
        ) : conversao ? (
          <div className="flex flex-col gap-6">
            <p className="text-xs text-muted-foreground">
              {t(
                "Propostas: contatos com negócio criado no período. Vendas: contatos com negócio ganho fechado no período. Conversão = vendas ÷ contatos.",
              )}{" "}
              {t(
                "O anúncio é o primeiro toque do contato; a tela do Google Ads conta pela origem de cada negócio, então os números podem diferir.",
              )}
            </p>

            <section aria-label={t("Por anúncio")}>
              <h3 className="mb-2 text-sm font-medium">{t("Por anúncio")}</h3>
              <Table className="max-md:block">
                <TableHeader className="max-md:hidden">
                  <TableRow>
                    <TableHead>{t("Anúncio")}</TableHead>
                    <TableHead className="text-right">{t("Contatos")}</TableHead>
                    <TableHead className="text-right">{t("Propostas")}</TableHead>
                    <TableHead className="text-right">{t("Vendas")}</TableHead>
                    <TableHead className="text-right">{t("Valor vendido")}</TableHead>
                    <TableHead className="text-right">{t("Taxa de conversão")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="max-md:block">
                  {conversao.por_anuncio.map((linha, indice) => (
                    <TableRow
                      key={linha.ad_id ?? `${linha.titulo ?? "sem-id"}-${indice}`}
                      className={LINHA_EM_CARTAO}
                    >
                      <TableCell className={CELULA_DO_ROTULO}>
                        {rotuloDoAnuncio(linha, t)}
                      </TableCell>
                      <CelulasDeConversao linha={linha} t={t} moeda={moeda} porcentagem={porcentagem} />
                    </TableRow>
                  ))}
                  {/* A linha que impede o total de engolir quem chegou sem campanha. */}
                  <TableRow className={LINHA_EM_CARTAO}>
                    <TableCell className={CELULA_DO_ROTULO}>{t("Sem anúncio")}</TableCell>
                    <CelulasDeConversao linha={conversao.sem_anuncio} t={t} moeda={moeda} porcentagem={porcentagem} />
                  </TableRow>
                  <TableRow className={LINHA_EM_CARTAO}>
                    <TableCell className={CELULA_DO_ROTULO}>{t("Total")}</TableCell>
                    <CelulasDeConversao linha={conversao.total} t={t} moeda={moeda} porcentagem={porcentagem} />
                  </TableRow>
                </TableBody>
              </Table>
            </section>

            <section aria-label={t("Por campanha")}>
              <h3 className="mb-2 text-sm font-medium">{t("Por campanha")}</h3>
              <Table className="max-md:block">
                <TableHeader className="max-md:hidden">
                  <TableRow>
                    <TableHead>{t("Campanha")}</TableHead>
                    <TableHead className="text-right">{t("Contatos")}</TableHead>
                    <TableHead className="text-right">{t("Propostas")}</TableHead>
                    <TableHead className="text-right">{t("Vendas")}</TableHead>
                    <TableHead className="text-right">{t("Valor vendido")}</TableHead>
                    <TableHead className="text-right">{t("Taxa de conversão")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="max-md:block">
                  {conversao.por_campanha.map((linha, indice) => (
                    <TableRow key={linha.campanha ?? `sem-campanha-${indice}`} className={LINHA_EM_CARTAO}>
                      <TableCell className={CELULA_DO_ROTULO}>{linha.campanha}</TableCell>
                      <CelulasDeConversao linha={linha} t={t} moeda={moeda} porcentagem={porcentagem} />
                    </TableRow>
                  ))}
                  <TableRow className={LINHA_EM_CARTAO}>
                    <TableCell className={CELULA_DO_ROTULO}>{t("Sem campanha")}</TableCell>
                    <CelulasDeConversao linha={conversao.sem_campanha} t={t} moeda={moeda} porcentagem={porcentagem} />
                  </TableRow>
                  <TableRow className={LINHA_EM_CARTAO}>
                    <TableCell className={CELULA_DO_ROTULO}>{t("Total")}</TableCell>
                    <CelulasDeConversao linha={conversao.total} t={t} moeda={moeda} porcentagem={porcentagem} />
                  </TableRow>
                </TableBody>
              </Table>
            </section>
          </div>
        ) : (
          <Table className="max-md:block">
            <TableHeader className="max-md:hidden">
              <TableRow>
                <TableHead>{t("Anúncio")}</TableHead>
                <TableHead className="text-right">{t("Contatos")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
              {anuncios.map((linha, indice) => (
                <TableRow
                  key={linha.ad_id ?? `${linha.titulo ?? "sem-id"}-${indice}`}
                  className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
                >
                  <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                    {rotuloDoAnuncio(linha, t)}
                  </TableCell>
                  <TableCell data-rotulo={t("Contatos")} className={CELULA_DE_NUMERO}>
                    {linha.total}
                  </TableCell>
                </TableRow>
              ))}
              {/* A linha que impede o total de engolir quem chegou sem campanha. */}
              <TableRow className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2">
                <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                  {t("Sem anúncio")}
                </TableCell>
                <TableCell data-rotulo={t("Contatos")} className={CELULA_DE_NUMERO}>
                  {relatorio.sem_anuncio}
                </TableCell>
              </TableRow>
              <TableRow className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2">
                <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                  {t("Total")}
                </TableCell>
                <TableCell data-rotulo={t("Contatos")} className={CELULA_DE_NUMERO}>
                  {relatorio.total}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
