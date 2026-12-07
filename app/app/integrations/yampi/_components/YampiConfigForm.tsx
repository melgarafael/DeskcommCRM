"use client";

import * as React from "react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { disconnectYampi, saveYampiIntegration } from "@/app/actions/integrations/yampi";

interface Props {
  isAdmin: boolean;
  isConnected: boolean;
  initialAlias: string;
  webhookUrl: string | null;
}

export function YampiConfigForm({ isAdmin, isConnected, initialAlias, webhookUrl }: Props) {
  const [storeAlias, setStoreAlias] = React.useState(initialAlias);
  const [webhookSecret, setWebhookSecret] = React.useState("");
  const [pending, startTransition] = useTransition();

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await saveYampiIntegration({ webhookSecret, storeAlias });
      if (!res.ok) {
        toast.error(`Erro ao salvar integração Yampi: ${res.error}`);
        return;
      }
      setWebhookSecret("");
      toast.success("Integração Yampi salva! Copie a URL do webhook abaixo.");
    });
  }

  function handleDisconnect() {
    startTransition(async () => {
      const res = await disconnectYampi();
      if (!res.ok) {
        toast.error(`Erro ao desconectar Yampi: ${res.error}`);
        return;
      }
      toast.success("Integração Yampi desconectada.");
    });
  }

  function handleCopy() {
    if (!webhookUrl) return;
    void navigator.clipboard.writeText(webhookUrl);
    toast.success("URL do webhook copiada!");
  }

  return (
    <div className="space-y-6">
      {webhookUrl ? (
        <div className="rounded-md border border-border bg-muted/40 p-4 space-y-2">
          <Label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            URL do Webhook na Yampi
          </Label>
          <div className="flex items-center gap-2">
            <Input readOnly value={webhookUrl} className="font-mono text-xs" />
            <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
              Copiar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Cole esta URL em <strong>Yampi › Configurações › Webhooks</strong> e marque os eventos{" "}
            <code>order.created</code>, <code>order.paid</code>, <code>order.status.updated</code>,{" "}
            <code>transaction.payment.refused</code> e <code>cart.abandoned</code>.
          </p>
        </div>
      ) : null}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="yampi-alias">Alias da loja na Yampi (opcional)</Label>
          <Input
            id="yampi-alias"
            placeholder="ex.: minha-loja"
            value={storeAlias}
            onChange={(e) => setStoreAlias(e.target.value)}
            disabled={!isAdmin || pending}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="yampi-secret">
            Chave Secreta do Webhook (<code>X-Yampi-Hmac-SHA256</code>)
          </Label>
          <Input
            id="yampi-secret"
            type="password"
            placeholder={isConnected ? "Digite para atualizar a chave secreta" : "Cole a secret key gerada na Yampi"}
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            required
            minLength={8}
            disabled={!isAdmin || pending}
          />
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!isAdmin || pending}>
            {pending ? "Salvando..." : isConnected ? "Atualizar chave" : "Ativar conector Yampi"}
          </Button>
          {isConnected && isAdmin ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={handleDisconnect}
            >
              Desconectar
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
