"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { PixDaEmpresa as Pix } from "@/lib/pagamentos/pix-da-empresa";

const CHAVE = ["pagamentos", "pix"];

export const usePixDaEmpresa = () =>
  useQuery({ queryKey: CHAVE, queryFn: async () => (await apiClient.get<{ data: { pix: Pix | null } }>("/api/v1/pagamentos/pix")).data.pix });

/** Cobrar com a chave Pix da empresa: sem taxa e sem conta conectada, mas quem confere é uma pessoa. */
export function PixDaEmpresa() {
  const t = useT();
  const leitura = usePixDaEmpresa();
  if (leitura.isPending) return <Skeleton className="h-48 w-full" />;
  if (leitura.isError) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-error-fg">{t("Não consegui ler a chave Pix da empresa.")}</p>
        <Button size="sm" variant="outline" onClick={() => void leitura.refetch()}>{t("Tentar de novo")}</Button>
      </div>
    );
  }
  return <Formulario key={leitura.data?.chave ?? ""} pix={leitura.data} />;
}

function Formulario({ pix }: { pix: Pix | null }) {
  const t = useT();
  const router = useRouter();
  const consultas = useQueryClient();
  const [chave, setChave] = useState(pix?.chave ?? "");
  const [nome, setNome] = useState(pix?.nome ?? "");
  const [cidade, setCidade] = useState(pix?.cidade ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const mudar = useMutation({
    mutationFn: async (novo: Pix | null) =>
      (novo ? await apiClient.put<{ data: { pix: Pix | null } }>("/api/v1/pagamentos/pix", novo) : await apiClient.delete<{ data: { pix: Pix | null } }>("/api/v1/pagamentos/pix")).data.pix,
    onMutate: () => setErro(null),
    onSuccess: (gravado) => {
      consultas.setQueryData(CHAVE, gravado);
      // O item Cobrar das conversas depende disto: a sessão é relida.
      router.refresh();
      toast.success(gravado ? t("Chave Pix salva.") : t("Chave Pix removida."));
    },
    onError: (e) => (e instanceof ApiError && !e.semEnvelope ? setErro(e.message) : showApiError(e)),
  });
  const completo = chave.trim() !== "" && nome.trim() !== "" && cidade.trim() !== "";
  return (
    <Card className="p-4" data-testid="pix-da-empresa">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (completo) mudar.mutate({ chave: chave.trim(), nome: nome.trim(), cidade: cidade.trim() });
        }}
      >
        <div className="space-y-1">
          <h2 className="text-base font-semibold">{t("Pix com a chave da empresa")}</h2>
          <p className="text-sm text-text-muted">
            {t("O cliente paga direto na conta da empresa, sem taxa. Ninguém avisa o sistema: quem gerencia olha o extrato e marca como paga.")}
          </p>
          <p className="text-sm text-text-muted">
            {t("O agente que pode cobrar usa esta chave quando não há conta conectada ou quando o meio de pagamento recusa a cobrança.")}
          </p>
        </div>
        <Field label={t("Chave Pix")} error={erro ?? undefined} description={t("Chave aleatória ou CNPJ. O cliente vê a chave ao pagar.")}>
          <Input id="pix-chave" autoComplete="off" spellCheck={false} maxLength={80} value={chave} onChange={(e) => (setChave(e.target.value), setErro(null))} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("Nome de quem recebe")} description={t("Como está no banco.")}>
            <Input id="pix-nome" maxLength={100} value={nome} onChange={(e) => (setNome(e.target.value), setErro(null))} />
          </Field>
          <Field label={t("Cidade")}>
            <Input id="pix-cidade" maxLength={60} value={cidade} onChange={(e) => (setCidade(e.target.value), setErro(null))} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!completo || mudar.isPending}>{mudar.isPending ? t("Salvando…") : t("Salvar")}</Button>
          {pix && (
            <Button type="button" variant="ghost" className="text-error-fg" disabled={mudar.isPending} onClick={() => mudar.mutate(null)}>
              {t("Parar de usar esta chave")}
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
