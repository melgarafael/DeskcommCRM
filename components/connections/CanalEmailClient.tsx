"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import { copyToClipboard } from "@/lib/clipboard";
import { useT } from "@/hooks/i18n/useT";

/**
 * Conectar a caixa de e-mail da empresa (#1121, fatia T1b).
 *
 * O operador informa o endereço da caixa e o segredo do webhook que o painel do
 * provedor mostra. O servidor grava o segredo cifrado, gera a URL neutra do
 * webhook e devolve essa URL para copiar — o segredo nunca volta num GET.
 *
 * A conta de e-mail da organização precisa estar configurada antes: sem ela o
 * envio não sai pela caixa da empresa, e o conectar fica desabilitado.
 */
const ROTA = "/api/v1/channels/email";

interface Estado {
  label: string;
  connected: boolean;
  channel_session_id: string | null;
  email_address: string | null;
  status: string | null;
  webhook_url: string | null;
  account_ready: boolean;
  has_webhook_secret: boolean;
}

export function CanalEmailClient() {
  const t = useT();
  const qc = useQueryClient();
  const { data: estado = null } = useQuery({
    queryKey: ["canal-email"],
    queryFn: async () => (await apiClient.get<{ data: Estado }>(ROTA)).data,
  });
  const [endereco, setEndereco] = useState("");
  const [segredo, setSegredo] = useState("");
  const [ocupado, setOcupado] = useState<"conectar" | "desconectar" | null>(null);

  const carregar = () => qc.invalidateQueries({ queryKey: ["canal-email"] });
  const conectado = estado?.connected ?? false;
  const semConta = estado?.account_ready === false;

  const conectar = async () => {
    setOcupado("conectar");
    try {
      await apiClient.post(ROTA, {
        email_address: endereco.trim(),
        webhook_secret: segredo.trim(),
      });
      // O segredo sai da memória da tela assim que é gravado: ele não volta num GET.
      setSegredo("");
      toast.success(t("A caixa de e-mail foi conectada."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível conectar."));
    } finally {
      setOcupado(null);
    }
  };

  const desconectar = async () => {
    setOcupado("desconectar");
    try {
      await apiClient.delete(ROTA);
      toast.success(t("Caixa de e-mail desconectada."));
      await carregar();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível desconectar."));
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="canal-email">
      <Card className="flex flex-col gap-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">
              {t("Conectar a caixa de e-mail")} {estado?.label ? `(${estado.label})` : ""}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t("Informe o endereço da caixa de e-mail e o segredo do webhook que o painel do provedor mostra.")}
            </p>
          </div>
          {conectado ? (
            <Badge variant="secondary">{t("Conectado")}</Badge>
          ) : (
            <Badge variant="outline">{t("Não conectado")}</Badge>
          )}
        </div>

        {semConta && (
          <p className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground" data-testid="canal-email-sem-conta">
            {t(
              "A conta Resend da organização não está configurada. Peça a quem administra a empresa para conectar a conta antes de conectar a caixa.",
            )}
          </p>
        )}

        {conectado && (
          <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-medium" data-testid="canal-email-endereco">
                  {estado?.email_address ?? "—"}
                </p>
                <p className="text-xs text-muted-foreground">{estado?.status ?? "—"}</p>
              </div>
              <Button variant="outline" size="sm" onClick={desconectar} disabled={ocupado !== null}>
                {ocupado === "desconectar" ? t("Desconectando…") : t("Desconectar")}
              </Button>
            </div>
            {estado?.webhook_url && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t("URL do webhook")}
                </span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 overflow-x-auto rounded-md bg-muted px-2 py-1.5 text-xs">
                    {estado.webhook_url}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      await copyToClipboard(estado.webhook_url ?? "");
                      toast.success(t("Copiado."));
                    }}
                  >
                    {t("Copiar")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-email-endereco">{t("Endereço da caixa")}</Label>
          <Input
            id="canal-email-endereco"
            type="email"
            value={endereco}
            onChange={(e) => setEndereco(e.target.value)}
            placeholder="atendimento@suaempresa.com"
            autoComplete="off"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-email-segredo">{t("Segredo do webhook")}</Label>
          <Input
            id="canal-email-segredo"
            type="password"
            value={segredo}
            onChange={(e) => setSegredo(e.target.value)}
            placeholder="whsec_…"
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {t("O segredo de assinatura do webhook (começa com whsec_).")}
          </p>
        </div>

        <div>
          <Button
            onClick={conectar}
            disabled={
              ocupado !== null || semConta || endereco.trim().length === 0 || segredo.trim().length === 0
            }
          >
            {ocupado === "conectar"
              ? t("Conectando…")
              : conectado
                ? t("Reconectar")
                : t("Conectar")}
          </Button>
        </div>
      </Card>
    </div>
  );
}
