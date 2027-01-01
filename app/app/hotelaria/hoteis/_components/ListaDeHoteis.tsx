"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

import { nomeDoAdaptador, URL_DOS_HOTEIS, type HotelDaLista } from "./tipos";

export function EstadoDaConexaoDoHotel({ hotel }: { hotel: Pick<HotelDaLista, "estado_da_conexao" | "falhas_seguidas"> }) {
  const t = useT();
  if (hotel.estado_da_conexao === "recebendo") return <span className="text-success-fg">{t("Recebendo")}</span>;
  if (hotel.estado_da_conexao === "falhando") {
    return (
      <span className="text-warning-fg">
        {hotel.falhas_seguidas === 1
          ? t("Com falha há 1 tentativa")
          : t("Com falha há {n} tentativas").replace("{n}", String(hotel.falhas_seguidas))}
      </span>
    );
  }
  return <span className="text-text-muted">{t("Nunca recebeu")}</span>;
}

/** Os hotéis da empresa e o estado da conexão de cada um. */
export function ListaDeHoteis() {
  const t = useT();
  const consulta = useQuery({
    queryKey: ["hotelaria", "hoteis"],
    queryFn: async () => (await apiClient.get<{ data: HotelDaLista[] }>(URL_DOS_HOTEIS)).data,
  });
  const hoteis = consulta.data ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">{t("Hotéis")}</h1>
        <Button asChild>
          <Link href="/app/hotelaria/hoteis/novo">{t("Cadastrar hotel")}</Link>
        </Button>
      </div>
      {consulta.isError ? (
        <Card className="p-6 text-sm text-warning-fg">
          {t("Não consegui carregar os hotéis agora. Recarregue a página.")}
        </Card>
      ) : consulta.isLoading ? (
        <Card className="p-6 text-sm text-text-muted">{t("Carregando…")}</Card>
      ) : hoteis.length === 0 ? (
        <Card className="space-y-2 p-6">
          <p>{t("Nenhum hotel cadastrado ainda.")}</p>
          <p className="text-sm text-text-muted">
            {t("Cadastre o primeiro hotel para receber as reservas do sistema dele.")}
          </p>
        </Card>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Nome")}</TableHead>
                <TableHead>{t("Conexão")}</TableHead>
                <TableHead>{t("Estado")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {hoteis.map((hotel) => (
                <TableRow key={hotel.id}>
                  <TableCell>
                    <Link className="font-medium underline-offset-2 hover:underline" href={`/app/hotelaria/hoteis/${hotel.id}`}>
                      {hotel.nome}
                    </Link>
                    {!hotel.ativa && <span className="ml-2 text-xs text-text-muted">{t("(desativado)")}</span>}
                  </TableCell>
                  <TableCell>{nomeDoAdaptador(hotel.adaptador, t)}</TableCell>
                  <TableCell>
                    <EstadoDaConexaoDoHotel hotel={hotel} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
