"use client";

/**
 * Cartão "CONTATOS NOVOS" (#5627) — quantas pessoas chegaram no período e de
 * qual anúncio de primeiro toque, lendo `contacts.source_metadata` com o mesmo
 * leitor do cartão "Anúncio de origem" da conversa.
 *
 * A tela só APRESENTA: a conta (total, linhas por anúncio, `sem_anuncio`) mora
 * em `lib/metrics/contatos-novos.ts`, testada lá. Somar de novo aqui faria a
 * tela e o teste dizerem coisas diferentes — a mesma doutrina do quadro "Por
 * canal" ao lado.
 *
 * Quem chegou sem anúncio tem linha EXPLÍCITA e entra no rodapé "Total": é
 * contato, mesmo sem campanha. Uma linha por anúncio some do cartão quando o
 * anúncio não tem nome? Não: o rótulo cai para "Anúncio <id>", nunca para nada.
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
import { useT } from "@/hooks/i18n/useT";
import { useContatosNovos } from "@/hooks/metrics/useContatosNovos";
import type { LinhaDeAnuncio } from "@/lib/metrics/contatos-novos";
import type { JanelaDeMetricas } from "@/lib/metrics/periodo-do-desempenho";
import { ErroDoPainel } from "./ErroDoPainel";

/** A mesma célula de número dos outros quadros: "Rótulo valor" no cartão do celular. */
const CELULA_DE_NUMERO =
  "text-right tabular-nums max-md:p-0 max-md:text-left max-md:before:mr-1 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]";

function rotuloDoAnuncio(linha: LinhaDeAnuncio, t: (texto: string) => string): string {
  if (linha.titulo) return linha.titulo;
  if (linha.ad_id) return `${t("Anúncio")} ${linha.ad_id.slice(0, 8)}`;
  return t("Anúncio");
}

interface Props {
  janela: JanelaDeMetricas;
}

export function ContatosNovosPanel({ janela }: Props) {
  const t = useT();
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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("Contatos novos")} · {relatorio.total}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {relatorio.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Nenhum contato novo no período.")}</p>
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
