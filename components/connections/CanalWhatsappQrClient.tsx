"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { lerEstadoDoCanal, nomeDoCanal } from "@/lib/channels/estado";
import { useT } from "@/hooks/i18n/useT";

/**
 * Conexão de um número de WhatsApp por QR usando um servidor de WhatsApp.
 *
 * A tela não nomeia o fornecedor (`lint:channels`): o rótulo vem do servidor
 * em `label`, e o texto fala em "servidor de WhatsApp" e "instância".
 *
 * O token da instância só existe no formulário recém-digitado: é enviado uma
 * vez, o campo é limpo, e nem a listagem nem o estado devolvido pela API o
 * trazem de volta. Desconectar remove apenas o recebimento no CRM — a instância
 * no servidor não é deslogada nem apagada.
 */

const ROTA = "/api/v1/channels/whatsapp-qr";

interface Conexao {
  id: string;
  display_name: string | null;
  phone_number: string | null;
  status: string | null;
  webhook_url?: string | null;
  created_at?: string | null;
}

interface Estado {
  label: string;
  modes: { managed: boolean; manual: boolean };
  connections: Conexao[];
}

interface StatusVivo {
  session_id: string;
  display_name: string | null;
  phone_number: string | null;
  connected: boolean;
  logged_in: boolean;
  qr_code: string | null;
  jid: string | null;
  status: string;
  reachable: boolean;
}

function emPareamento(status: string | null | undefined): boolean {
  return status === "STARTING" || status === "SCAN_QR_CODE";
}

export function CanalWhatsappQrClient() {
  const t = useT();
  const qc = useQueryClient();
  const { data: estado = null } = useQuery({
    queryKey: ["canal-whatsapp-qr"],
    queryFn: async () => (await apiClient.get<{ data: Estado }>(ROTA)).data,
  });

  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [pareandoId, setPareandoId] = useState<string | null>(null);
  const [concluidoId, setConcluidoId] = useState<string | null>(null);
  const [alvoDesconexao, setAlvoDesconexao] = useState<Conexao | null>(null);

  const carregar = () => qc.invalidateQueries({ queryKey: ["canal-whatsapp-qr"] });

  const conexaoDaLista =
    estado?.connections.find((c) => c.id !== concluidoId && emPareamento(c.status)) ?? null;
  const idPareamento = pareandoId ?? conexaoDaLista?.id ?? null;

  const { data: statusVivo = null } = useQuery({
    queryKey: ["canal-whatsapp-qr-status", idPareamento],
    queryFn: async () =>
      (
        await apiClient.get<{ data: StatusVivo }>(
          `/api/v1/channels/whatsapp-qr/status?session_id=${encodeURIComponent(idPareamento!)}`,
        )
      ).data,
    enabled: Boolean(idPareamento),
    refetchInterval: (query) => {
      const s = (query.state.data as StatusVivo | undefined)?.status;
      return s === "WORKING" ? false : 2000;
    },
  });

  const statusAtual = statusVivo?.status;
  useEffect(() => {
    if (statusAtual !== "WORKING" || !idPareamento) return;
    // A transição de estado chega da rede; fechar o pareamento é a reação a
    // esse evento externo (e a query fica desligada no mesmo render).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setConcluidoId(idPareamento);
    setPareandoId(null);
    void qc.invalidateQueries({ queryKey: ["canal-whatsapp-qr"] });
  }, [statusAtual, idPareamento, qc]);

  const conectarManual = async () => {
    setOcupado("manual");
    try {
      await apiClient.post(ROTA, {
        acao: "conectar_manual",
        base_url: baseUrl.trim(),
        token: token.trim(),
      });
      setToken("");
      toast.success(t("Conexão iniciada. Escaneie o QR para conectar."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível conectar."));
    } finally {
      setOcupado(null);
    }
  };

  const conectarGerenciado = async () => {
    setOcupado("gerenciado");
    try {
      await apiClient.post(ROTA, { acao: "conectar_gerenciado" });
      toast.success(t("Conexão iniciada. Escaneie o QR para conectar."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível conectar."));
    } finally {
      setOcupado(null);
    }
  };

  const reconectar = async (sessionId: string) => {
    setOcupado(`reconectar:${sessionId}`);
    try {
      await apiClient.post(ROTA, { acao: "reconectar", session_id: sessionId });
      setConcluidoId(null);
      qc.removeQueries({ queryKey: ["canal-whatsapp-qr-status", sessionId] });
      setPareandoId(sessionId);
      toast.success(t("Instância reconectada. Escaneie o QR se ele aparecer."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível reconectar."));
    } finally {
      setOcupado(null);
    }
  };

  const confirmarDesconexao = async () => {
    const alvo = alvoDesconexao;
    if (!alvo) return;
    setOcupado(`desconectar:${alvo.id}`);
    try {
      await apiClient.post(ROTA, { acao: "desconectar", session_id: alvo.id });
      setAlvoDesconexao(null);
      if (pareandoId === alvo.id) setPareandoId(null);
      setConcluidoId(alvo.id);
      qc.removeQueries({ queryKey: ["canal-whatsapp-qr-status", alvo.id] });
      toast.success(t("Canal desconectado."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível desconectar."));
    } finally {
      setOcupado(null);
    }
  };

  const mostrarQr = statusVivo?.status === "SCAN_QR_CODE" && Boolean(statusVivo.qr_code);
  const nomeDoAlvo = alvoDesconexao ? nomeDoCanal(alvoDesconexao, t) : "";
  const podeConectarManual = baseUrl.trim().length > 0 && token.trim().length > 0 && ocupado === null;

  return (
    <div className="flex flex-col gap-4" data-testid="canal-whatsapp-qr">
      <Card className="flex flex-col gap-4 p-4">
        <div>
          <h3 className="text-sm font-semibold">
            {t("Conexões de WhatsApp por servidor")}
            {estado?.label ? ` (${estado.label})` : ""}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "Conecte um número já existente no seu servidor de WhatsApp ou crie uma instância gerenciada.",
            )}
          </p>
        </div>

        {estado && estado.connections.length === 0 && (
          <p className="text-xs text-muted-foreground">{t("Nenhuma conexão ainda.")}</p>
        )}

        {estado?.connections.map((c) => {
          const leitura = lerEstadoDoCanal(c.status);
          const nome = nomeDoCanal(c, t);
          const mostrarTelefone = Boolean(c.display_name?.trim() && c.phone_number?.trim());
          const reconectando = ocupado === `reconectar:${c.id}`;
          const desconectando = ocupado === `desconectar:${c.id}`;
          return (
            <div
              key={c.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm"
            >
              <div className="min-w-0">
                <p className="font-medium">{nome}</p>
                {mostrarTelefone && (
                  <p className="text-xs text-muted-foreground">{c.phone_number}</p>
                )}
                <Badge variant={leitura.tom}>{t(leitura.rotulo)}</Badge>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void reconectar(c.id)}
                  disabled={ocupado !== null}
                >
                  {reconectando ? t("Conectando…") : t("Reconectar")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setAlvoDesconexao(c)}
                  disabled={ocupado !== null}
                >
                  {desconectando ? t("Desconectando…") : t("Desconectar")}
                </Button>
              </div>
            </div>
          );
        })}
      </Card>

      {estado?.modes.managed && (
        <Card className="flex flex-col gap-3 p-4">
          <div>
            <h3 className="text-sm font-semibold">{t("Instância gerenciada")}</h3>
            <p className="text-xs text-muted-foreground">
              {t("Crie uma instância nova no servidor e escaneie o QR para conectar.")}
            </p>
          </div>
          <div>
            <Button
              onClick={() => void conectarGerenciado()}
              disabled={ocupado !== null}
            >
              {ocupado === "gerenciado" ? t("Conectando…") : t("Criar instância e conectar")}
            </Button>
          </div>
        </Card>
      )}

      <Card className="flex flex-col gap-4 p-4">
        <h3 className="text-sm font-semibold">{t("Conectar por servidor")}</h3>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="whatsapp-qr-url">{t("URL do servidor")}</Label>
          <Input
            id="whatsapp-qr-url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://servidor.exemplo.com"
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="whatsapp-qr-token">{t("Token da instância")}</Label>
          <Input
            id="whatsapp-qr-token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "O token fica guardado cifrado. Depois de gravar ele não é mostrado de novo.",
            )}
          </p>
        </div>
        <div>
          <Button onClick={() => void conectarManual()} disabled={!podeConectarManual}>
            {ocupado === "manual" ? t("Conectando…") : t("Conectar")}
          </Button>
        </div>
      </Card>

      <AlertDialog
        open={alvoDesconexao !== null}
        onOpenChange={(aberto) => {
          if (!aberto) setAlvoDesconexao(null);
        }}
      >
        <AlertDialogContent data-testid="dialogo-desconectar-whatsapp-qr">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Desconectar {nome}?").replace("{nome}", nomeDoAlvo)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Desconectar remove só o recebimento deste número no CRM. A instância no servidor continua conectada — ela não é deslogada nem apagada.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado !== null}>{t("Cancelar")}</AlertDialogCancel>
            <Button
              onClick={() => void confirmarDesconexao()}
              disabled={ocupado !== null}
            >
              {t("Sim, desconectar")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(idPareamento)}
        onOpenChange={(aberto) => {
          if (aberto) return;
          if (idPareamento) setConcluidoId(idPareamento);
          setPareandoId(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Aguardando leitura do QR")}</DialogTitle>
            <DialogDescription>
              {t(
                "Escanear o QR no celular em WhatsApp → Aparelhos conectados → Conectar um aparelho.",
              )}
            </DialogDescription>
          </DialogHeader>
          {mostrarQr && statusVivo?.qr_code ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              alt={t("QR para conectar o WhatsApp")}
              src={statusVivo.qr_code}
              className="mx-auto aspect-square w-full max-w-xs rounded-md border border-border bg-white p-2"
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t("Conectando…")}</p>
          )}
          {statusVivo && statusAtual !== "WORKING" && !mostrarQr && (
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => idPareamento && void reconectar(idPareamento)}
                disabled={ocupado !== null}
              >
                {t("Reconectar")}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
