"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormularioDoRamal, SituacaoDoRamal } from "@/components/voice/ramal/FormularioDoRamal";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { RamalNaTela } from "@/lib/voip/ramais/guardar";

interface Pessoa {
  user_id: string;
  nome: string;
  ramal: RamalNaTela | null;
}

/** A equipe e os ramais, na tela do PABX. O gestor vê; só o administrador edita. */
export function RamaisDaEquipe({ podeEditar }: { podeEditar: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [aberta, setAberta] = useState<string | null>(null);
  const { data: equipe, isPending, isError } = useQuery({
    queryKey: ["voip", "ramal", "equipe"],
    queryFn: () => apiClient.get<{ data: Pessoa[] }>("/api/v1/voip/ramais").then((r) => r.data),
    refetchInterval: 10_000,
  });
  const pessoa = equipe?.find((p) => p.user_id === aberta);
  return (
    <Card id="ramais" className="max-w-2xl">
      <CardHeader>
        <CardTitle>{t("Ramais da equipe")}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {t("Cada pessoa atende e liga com o próprio ramal deste PABX, e em cada um dá para deixar a IA atender. Ao salvar, o ramal conecta sozinho. Ela também pode preencher o dela no perfil.")}
        </p>
      </CardHeader>
      <CardContent>
        {isPending ? <p className="text-sm text-muted-foreground">{t("Carregando…")}</p> : null}
        {isError ? <p role="alert" className="text-sm">{t("Não foi possível carregar os ramais.")}</p> : null}
        <ul className="divide-y">
          {(equipe ?? []).map((p) => (
            <li key={p.user_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{p.nome}</p>
                {p.ramal ? (
                  <SituacaoDoRamal ramal={p.ramal} />
                ) : (
                  <span className="text-sm text-muted-foreground">{t("Sem ramal")}</span>
                )}
              </div>
              {p.ramal ? <span className="text-sm font-semibold tabular-nums">{p.ramal.ramal}</span> : null}
              {podeEditar ? (
                <Button variant="outline" size="sm" onClick={() => setAberta(p.user_id)}>
                  {p.ramal ? t("Editar") : t("Adicionar ramal")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
      <Dialog open={!!pessoa} onOpenChange={(v) => !v && setAberta(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Ramal da pessoa")}</DialogTitle>
            <DialogDescription>{pessoa?.nome}</DialogDescription>
          </DialogHeader>
          {pessoa ? (
            <FormularioDoRamal
              key={pessoa.user_id}
              ramal={pessoa.ramal}
              endereco={`/api/v1/voip/ramais/${pessoa.user_id}`}
              aoMudar={() => {
                setAberta(null);
                void queryClient.invalidateQueries({ queryKey: ["voip", "ramal"] });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
