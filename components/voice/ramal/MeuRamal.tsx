"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormularioDoRamal, SituacaoDoRamal } from "@/components/voice/ramal/FormularioDoRamal";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { RamalNaTela } from "@/lib/voip/ramais/guardar";

/** "Meu ramal", no perfil. `pabxCadastrado` falso = falta o administrador dizer onde é o PABX. */
export function MeuRamal({ pabxCadastrado }: { pabxCadastrado: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: ramal, isPending, isError } = useQuery({
    queryKey: ["voip", "ramal", "meu"],
    queryFn: () => apiClient.get<{ data: RamalNaTela | null }>("/api/v1/voip/ramal").then((r) => r.data),
    refetchInterval: 10_000,
  });
  return (
    <Card id="meu-ramal" className="max-w-2xl">
      <CardHeader>
        <CardTitle>{t("Meu ramal")}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {t("Atenda e ligue pelo CRM com o seu ramal do PABX. Ele só toca para você com o CRM aberto; em “Quem atende este ramal” dá para deixar a IA atender.")}
        </p>
        {ramal ? <SituacaoDoRamal ramal={ramal} /> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!pabxCadastrado ? (
          <p role="status" className="text-sm">
            {t("O endereço do PABX ainda não foi cadastrado. Peça a quem administra a empresa.")}
          </p>
        ) : null}
        {isError ? <p role="alert" className="text-sm">{t("Não foi possível carregar o ramal.")}</p> : null}
        {!isPending && !isError ? (
          <FormularioDoRamal
            // Trocou de ramal (ou removeu): o formulário recomeça do que está salvo.
            key={ramal?.id ?? "novo"}
            ramal={ramal ?? null}
            endereco="/api/v1/voip/ramal"
            aoMudar={() => void queryClient.invalidateQueries({ queryKey: ["voip", "ramal"] })}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
