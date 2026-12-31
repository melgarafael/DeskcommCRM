"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback } from "react";

import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

import { AbaConexao } from "./AbaConexao";
import { AbaDados } from "./AbaDados";
import { AbaFunilEJornada } from "./AbaFunilEJornada";
import { AbaTradutor } from "./AbaTradutor";
import { EstadoDaConexaoDoHotel } from "./ListaDeHoteis";
import { URL_DOS_HOTEIS, type HotelDetalhado } from "./tipos";

/**
 * O detalhe do hotel, em quatro abas: Dados · Conexão · Tradutor · Funil e
 * jornada. As abas só montam depois que o hotel chegou (as abas do Radix geram
 * ids no cliente; montar no SSR desalinha a hidratação — mesmo padrão de
 * `WebhooksClient`).
 */
export function DetalheDoHotel({ id }: { id: string }) {
  const t = useT();
  const consulta = useQuery({
    queryKey: ["hotelaria", "hotel", id],
    queryFn: async () => (await apiClient.get<{ data: HotelDetalhado }>(`${URL_DOS_HOTEIS}/${id}`)).data,
  });
  const hotel = consulta.data;
  const { refetch } = consulta;
  const recarregar = useCallback(async () => {
    await refetch();
  }, [refetch]);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <Link className="text-sm text-text-muted hover:underline" href="/app/hotelaria/hoteis">
        {t("← Hotéis")}
      </Link>
      {consulta.isError ? (
        <Card className="p-6 text-sm text-warning-fg">{t("Não consegui carregar o hotel agora. Recarregue a página.")}</Card>
      ) : !hotel ? (
        <Card className="p-6 text-sm text-text-muted">{t("Carregando…")}</Card>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-xl font-semibold">{hotel.nome}</h1>
            <EstadoDaConexaoDoHotel hotel={hotel} />
          </div>
          <Tabs defaultValue="dados">
            <TabsList>
              <TabsTrigger value="dados">{t("Dados")}</TabsTrigger>
              <TabsTrigger value="conexao">{t("Conexão")}</TabsTrigger>
              <TabsTrigger value="tradutor">{t("Tradutor")}</TabsTrigger>
              <TabsTrigger value="funil">{t("Funil e jornada")}</TabsTrigger>
            </TabsList>
            <TabsContent value="dados">
              <AbaDados hotel={hotel} aoSalvar={recarregar} />
            </TabsContent>
            <TabsContent value="conexao">
              <AbaConexao hotel={hotel} />
            </TabsContent>
            <TabsContent value="tradutor">
              <AbaTradutor hotel={hotel} aoMudar={recarregar} />
            </TabsContent>
            <TabsContent value="funil">
              <AbaFunilEJornada hotel={hotel} aoMudar={recarregar} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
