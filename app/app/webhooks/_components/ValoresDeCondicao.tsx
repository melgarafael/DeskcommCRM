"use client";

import { useQuery } from "@tanstack/react-query";

import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { etapasPorFunil, useEtapasDeGatilho } from "@/hooks/followup/useEtapasDeGatilho";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/**
 * O valor da condição "Funil do negócio" (`lead.pipeline_id`): os funis da
 * empresa pelo nome. É o "filtrar pelo funil" que a tela de hotéis pede antes
 * de ligar o funil da hospedagem (decisão 5 da hotelaria) — e serve a qualquer
 * regra de negócio. Grava o id, que é o que o motor compara.
 */
export function FunilDaCondicao({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const t = useT();
  const { etapas, carregando, falhou } = useEtapasDeGatilho();
  const funis = etapasPorFunil(etapas);
  const conhecido = funis.some((f) => f.id === value);
  return (
    <div className="flex-1 basis-40 space-y-1">
      <Select value={conhecido ? value : ""} onValueChange={onChange} disabled={carregando || falhou}>
        <SelectTrigger aria-label={t("Funil do negócio")}>
          <SelectValue placeholder={carregando ? t("Carregando…") : t("Funil")} />
        </SelectTrigger>
        <SelectContent>
          {funis.map((f) => (
            <SelectItem key={f.id} value={f.id}>
              {f.nome}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {falhou && (
        <p className="text-xs text-warning-fg">
          {t("Não consegui carregar os funis agora. O que estava escolhido continua salvo — recarregue a página para escolher outro.")}
        </p>
      )}
    </div>
  );
}

/**
 * O valor da condição "Hotel" (`event.propriedade_id` nos gatilhos da
 * hotelaria): os hotéis da empresa pelo nome. Sem acesso à lista (papel ou
 * hotelaria desligada), volta ao campo de texto com o id — a regra salva
 * continua editável.
 */
export function HotelDaCondicao({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const t = useT();
  const consulta = useQuery({
    queryKey: ["hotelaria", "hoteis"],
    queryFn: async () =>
      (await apiClient.get<{ data: Array<{ id: string; nome: string }> }>("/api/v1/hotelaria/propriedades")).data,
    retry: false,
  });
  if (consulta.isError) {
    return (
      <Input className="flex-1 basis-40" value={value} onChange={(e) => onChange(e.target.value)} placeholder={t("Id do hotel")} />
    );
  }
  const hoteis = consulta.data ?? [];
  const conhecido = hoteis.some((h) => h.id === value);
  return (
    <Select value={conhecido ? value : ""} onValueChange={onChange} disabled={consulta.isLoading}>
      <SelectTrigger className="flex-1 basis-40" aria-label={t("Hotel")}>
        <SelectValue placeholder={consulta.isLoading ? t("Carregando…") : t("Hotel")} />
      </SelectTrigger>
      <SelectContent>
        {hoteis.map((h) => (
          <SelectItem key={h.id} value={h.id}>
            {h.nome}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
