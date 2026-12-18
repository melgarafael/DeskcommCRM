"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useCapacidadesLigadas } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { StatusCanonico } from "@/lib/hotelaria/contrato";
import { diaEMes } from "@/lib/hotelaria/datas-na-tela";
import { ArrowRight } from "@/lib/ui/icons";

/**
 * "Hospedagem" — as estadias do contato na lateral da conversa (T7 do módulo
 * opcional Hotelaria, docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * Quem atende quer saber, sem sair da conversa, se a pessoa está hospedada, em
 * que hotel e quarto, e quando chega ou sai. O bloco lê a API de reservas
 * (`contato_id`, da mais recente para a mais antiga, 10 no máximo), que já
 * traz o nome do hotel.
 *
 * Empresa sem a capacidade `hotelaria` (módulo não instalado ou desligado nela)
 * não vê o bloco nem dispara a leitura: a lateral de quem não é hotel continua
 * a mesma de antes. Um 404 da API (desligaram a hotelaria com a tela aberta)
 * também esconde o bloco; qualquer outra falha diz que falhou — nunca vira
 * "nenhuma reserva".
 */

type ReservaDoContato = {
  id: string;
  propriedade_nome: string | null;
  status: StatusCanonico;
  chegada: string;
  saida: string;
  quarto: string | null;
};

const FRASE_DO_STATUS: Record<StatusCanonico, string> = {
  pendente: "Reserva pendente em {hotel}",
  confirmada: "Reserva confirmada em {hotel}",
  hospedada: "Hospedado em {hotel}",
  finalizada: "Esteve em {hotel}",
  cancelada: "Reserva cancelada em {hotel}",
  nao_compareceu: "Não compareceu à reserva em {hotel}",
};

export function HospedagemDoContato({
  contactId,
  comSeparador = false,
}: {
  contactId: string;
  /** Na lateral, o bloco traz o separador de baixo: escondido, não deixa linha solta. */
  comSeparador?: boolean;
}) {
  const t = useT();
  const ligada = useCapacidadesLigadas().includes("hotelaria");

  const consulta = useQuery({
    queryKey: ["hotelaria", "reservas-do-contato", contactId],
    enabled: ligada,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<ReservaDoContato[]> => {
      const res = await apiClient.get<{ data: ReservaDoContato[] }>(
        `/api/v1/hotelaria/reservas?contato_id=${encodeURIComponent(contactId)}&ordem=-chegada&limit=10`,
      );
      return res.data ?? [];
    },
  });

  if (!ligada) return null;
  if (consulta.error instanceof ApiError && consulta.error.status === 404) return null;

  return (
    <>
      <section data-testid="hospedagem-do-contato">
        <h3 className="text-xs font-semibold text-text">{t("Hospedagem")}</h3>
        {consulta.isPending ? (
          <Skeleton className="mt-2 h-10 w-full" />
        ) : consulta.isError ? (
          <div className="mt-2 space-y-1">
            <p className="text-xs text-error-fg">{t("Não consegui ler as reservas.")}</p>
            <Button size="sm" variant="outline" onClick={() => void consulta.refetch()}>
              {t("Tentar de novo")}
            </Button>
          </div>
        ) : consulta.data.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("Nenhuma reserva deste contato.")}
          </p>
        ) : (
          <>
            <ul className="mt-2 space-y-1.5">
              {consulta.data.map((r) => {
                const partes = [
                  t(FRASE_DO_STATUS[r.status]).replace("{hotel}", r.propriedade_nome ?? t("hotel")),
                ];
                if (r.quarto) partes.push(t("quarto {quarto}").replace("{quarto}", r.quarto));
                partes.push(
                  t("{chegada} a {saida}")
                    .replace("{chegada}", diaEMes(r.chegada))
                    .replace("{saida}", diaEMes(r.saida)),
                );
                return (
                  <li
                    key={r.id}
                    data-testid={`hospedagem-${r.id}`}
                    data-status={r.status}
                    className="rounded-md border border-border p-2 text-xs"
                  >
                    {partes.join(" · ")}
                  </li>
                );
              })}
            </ul>
            <Button asChild size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs">
              <Link href="/app/hotelaria">
                {t("Ver no painel")}
                <ArrowRight size={12} className="ml-1" weight="regular" aria-hidden />
              </Link>
            </Button>
          </>
        )}
      </section>
      {comSeparador ? <Separator /> : null}
    </>
  );
}
