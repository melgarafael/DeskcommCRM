"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/** O interruptor da hotelaria da empresa. Desligar esconde tudo e não apaga nada. */
export function Configuracao({ ativa: inicial }: { ativa: boolean }) {
  const t = useT();
  const router = useRouter();
  const [ativa, setAtiva] = useState(inicial);
  const [salvando, setSalvando] = useState(false);

  async function gravar(nova: boolean) {
    setSalvando(true);
    try {
      await apiClient.patch("/api/v1/hotelaria/configuracao", { ativa: nova });
      setAtiva(nova);
      router.refresh();
      toast.success(t("Configuração salva."));
    } catch {
      toast.error(t("Não foi possível salvar a configuração."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <h1 className="text-xl font-semibold">{t("Hotelaria")}</h1>
      <Card className="space-y-4 p-6">
        <label className="flex items-center justify-between gap-4">
          <span>{t("Usar a hotelaria nesta empresa")}</span>
          <Switch checked={ativa} disabled={salvando} onCheckedChange={(nova) => void gravar(nova)} />
        </label>
        <p className="text-sm text-text-muted">
          {t("Liga o cadastro de hotéis, o painel do dia e as automações de hospedagem. Desligar esconde tudo e não apaga nada.")}
        </p>
        {ativa && (
          <Button asChild>
            <Link href="/app/hotelaria/hoteis">{t("Abrir hotéis")}</Link>
          </Button>
        )}
      </Card>
    </div>
  );
}
