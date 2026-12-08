"use client";

import * as React from "react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";
import { disconnectYampi, saveYampiIntegration } from "@/app/actions/integrations/yampi";

interface Props {
  isAdmin: boolean;
  isConnected: boolean;
  initialAlias: string;
  webhookUrl: string | null;
}

export function YampiConfigForm({ isAdmin, isConnected, initialAlias, webhookUrl }: Props) {
  const t = useT();
  const [storeAlias, setStoreAlias] = React.useState(initialAlias);
  const [webhookSecret, setWebhookSecret] = React.useState("");
  const [pending, startTransition] = useTransition();

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await saveYampiIntegration({ webhookSecret, storeAlias });
      if (!res.ok) {
        toast.error(`${t("Erro ao salvar integração Yampi:")} ${res.error}`);
        return;
      }
      setWebhookSecret("");
      toast.success(t("Integração Yampi salva! Copie a URL do webhook abaixo."));
    });
  }

  function handleDisconnect() {
    startTransition(async () => {
      const res = await disconnectYampi();
      if (!res.ok) {
        toast.error(`${t("Erro ao desconectar Yampi:")} ${res.error}`);
        return;
      }
      toast.success(t("Integração Yampi desconectada."));
    });
  }

  async function handleCopy() {
    if (!webhookUrl) return;
    const copied = await copyToClipboard(webhookUrl);
    if (copied) {
      toast.success(t("URL do webhook copiada!"));
    } else {
      toast.error(t("Não foi possível copiar a URL."));
    }
  }

  return (
    <div className="space-y-6">
      {webhookUrl ? (
        <div className="rounded-md border border-border bg-muted/40 p-4 space-y-2">
          <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("URL do Webhook na Yampi")}
          </Label>
          <div className="flex items-center gap-2">
            <Input readOnly value={webhookUrl} className="font-mono text-xs" />
            <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
              {t("Copiar")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Cole esta URL em")} <strong>{t("Yampi › Configurações › Webhooks")}</strong>{" "}
            {t("e marque os eventos")} <code>order.created</code>, <code>order.paid</code>,{" "}
            <code>order.status.updated</code>, <code>transaction.payment.refused</code>{" "}
            {t("e")} <code>cart.abandoned</code>.
          </p>
        </div>
      ) : null}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="yampi-alias">{t("Alias da loja na Yampi (opcional)")}</Label>
          <Input
            id="yampi-alias"
            placeholder={t("ex.: minha-loja")}
            value={storeAlias}
            onChange={(e) => setStoreAlias(e.target.value)}
            disabled={!isAdmin || pending}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="yampi-secret">
            {t("Chave Secreta do Webhook")} (<code>X-Yampi-Hmac-SHA256</code>)
          </Label>
          <Input
            id="yampi-secret"
            type="password"
            placeholder={
              isConnected
                ? t("Digite para atualizar a chave secreta")
                : t("Cole a secret key gerada na Yampi")
            }
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            minLength={8}
            disabled={!isAdmin || pending}
          />
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!isAdmin || pending}>
            {pending
              ? t("Salvando...")
              : isConnected
                ? t("Atualizar chave")
                : t("Ativar conector Yampi")}
          </Button>
          {isConnected && isAdmin ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={handleDisconnect}
            >
              {t("Desconectar")}
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
