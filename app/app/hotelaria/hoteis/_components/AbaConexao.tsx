"use client";

import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { comOCabecalho, HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/cabecalho";

import { QuadroDoSegredo } from "./QuadroDoSegredo";
import { mensagemDoErro, nomeDoAdaptador, URL_DOS_HOTEIS, type HotelDetalhado, type Recebimento } from "./tipos";

/** Uma reserva no contrato, para o exemplo de `curl` (o "mapeamento vazio" aceita assim). */
const CORPO_DE_EXEMPLO = {
  id_externo: "R-1001",
  status: "confirmada",
  chegada: "2026-12-20",
  saida: "2026-12-23",
  hospede: { nome: "Maria Souza", telefone: "+5511999990000" },
  quarto: "204",
};

function useRotulos() {
  const t = useT();
  const estado: Record<Recebimento["estado"], string> = {
    processado: t("Processado"),
    repetido: t("Repetido"),
    desatualizado: t("Desatualizado"),
    recusado: t("Recusado"),
  };
  const origem: Record<Recebimento["origem"], string> = {
    webhook: t("Webhook"),
    api: t("API"),
    sincronizacao: t("Sincronização"),
    teste: t("Teste"),
  };
  return { estado, origem };
}

/** Aba Conexão: como o sistema do hotel fala com o CRM, e o que chegou. */
export function AbaConexao({ hotel }: { hotel: HotelDetalhado }) {
  const t = useT();
  const idioma = useTagDeIdioma();
  const rotulos = useRotulos();
  const [segredo, setSegredo] = useState<string | null>(null);
  const [girando, setGirando] = useState(false);
  const url = `${typeof window === "undefined" ? "" : window.location.origin}${hotel.caminho_da_entrada}`;
  const curl = [
    `curl -X POST '${url}' \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "${HEADER_SEGREDO_DA_HOTELARIA}: <segredo>" \\`,
    `  -d '${JSON.stringify(CORPO_DE_EXEMPLO)}'`,
  ].join("\n");

  async function copiar(texto: string) {
    if (await copyToClipboard(texto)) toast.success(t("Copiado."));
    else toast.error(t("Não consegui copiar. Selecione o texto e copie à mão."));
  }

  async function girar() {
    setGirando(true);
    try {
      const r = await apiClient.post<{ data: { segredo: string } }>(`${URL_DOS_HOTEIS}/${hotel.id}/segredo`, {});
      setSegredo(r.data.segredo);
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível gerar um novo segredo.")));
    } finally {
      setGirando(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card className="space-y-4 p-6">
        <p>
          <span className="text-text-muted">{t("Adaptador:")}</span> {nomeDoAdaptador(hotel.adaptador, t)}
        </p>
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("Endereço que o sistema do hotel chama")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all rounded-md bg-surface px-2 py-1 text-sm">{url}</code>
            <Button type="button" variant="outline" size="sm" onClick={() => void copiar(url)}>
              {t("Copiar")}
            </Button>
          </div>
        </div>
        {segredo ? (
          <QuadroDoSegredo segredo={segredo} />
        ) : (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" disabled={girando}>
                {t("Gerar novo segredo")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Gerar novo segredo?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("O segredo atual para de funcionar na hora. Até você colar o novo no sistema do hotel, as reservas serão recusadas.")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction onClick={() => void girar()}>{t("Gerar novo segredo")}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("Exemplo de envio")}</p>
          <pre className="overflow-x-auto rounded-md bg-surface p-3 text-xs">{curl}</pre>
          <p className="text-sm text-text-muted">
            {comOCabecalho(t("No n8n ou no Make: nó HTTP Request, método POST, cabeçalho {cabecalho} com o segredo e o corpo em JSON. O sistema do hotel manda no formato dele; o Tradutor converte."))}
          </p>
        </div>
      </Card>
      <Card className="space-y-2 p-6">
        <p className="font-medium">{t("Últimos recebimentos")}</p>
        {hotel.recebimentos.length === 0 ? (
          <p className="text-sm text-text-muted">{t("Nada recebido ainda.")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Quando")}</TableHead>
                <TableHead>{t("Origem")}</TableHead>
                <TableHead>{t("Estado")}</TableHead>
                <TableHead>{t("Erro")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {hotel.recebimentos.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{new Date(r.recebido_em).toLocaleString(idioma)}</TableCell>
                  <TableCell>{rotulos.origem[r.origem] ?? r.origem}</TableCell>
                  <TableCell>{rotulos.estado[r.estado] ?? r.estado}</TableCell>
                  <TableCell className="max-w-xs truncate" title={r.erro ?? undefined}>
                    {r.erro ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
