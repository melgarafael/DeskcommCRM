import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import {
  ROTULO_DE_QUEM_DECIDE,
  ROTULO_DO_PADRAO,
  type EstadoDoRecurso,
  type RecursoOpcional,
} from "@/lib/recursos-opcionais/catalogo";

export const VARIANTE_DO_ESTADO: Record<EstadoDoRecurso, "success" | "neutral" | "info" | "warning"> = {
  ligado: "success",
  desligado: "neutral",
  varia: "info",
  nao_verificado: "neutral",
  nao_lido: "warning",
  sem_resposta: "warning",
};

/**
 * Uma linha do mapa de recursos opcionais, dentro de um `GrupoDeAjustes`. Só
 * LEITURA: o botão leva à tela onde a chave mora, e é lá que se liga (doc 80).
 */
export function LinhaDoRecurso({
  recurso,
  estado,
  rotuloDoEstado,
  ajustar,
  idioma,
  mostrarQuemDecide = true,
}: {
  recurso: RecursoOpcional;
  estado: EstadoDoRecurso;
  /** Já traduzido — cada tela escolhe a voz (ex.: "Disponível nesta instalação"). */
  rotuloDoEstado: string;
  /** `null` = sem botão (não há tela, ou quem vê não pode abri-la). */
  ajustar: string | null;
  idioma: Idioma;
  /** Fora em `/admin`: lá a resposta é sempre a mesma pessoa que está lendo. */
  mostrarQuemDecide?: boolean;
}) {
  return (
    <LinhaDeAjuste
      id={recurso.id}
      data-recurso={recurso.id}
      rotulo={traduzir(recurso.nome, idioma)}
      estado={<Badge variant={VARIANTE_DO_ESTADO[estado]}>{rotuloDoEstado}</Badge>}
      descricao={
        <div className="space-y-2">
          <p>{traduzir(recurso.oQueFaz, idioma)}</p>
          {/* Como ligar só interessa a quem ainda não ligou; com botão ao lado, ele já é a resposta. */}
          {recurso.comoLigar && estado !== "ligado" && !ajustar ? (
            <p className="wrap-anywhere">{traduzir(recurso.comoLigar, idioma)}</p>
          ) : null}
          {recurso.variaveis && estado !== "ligado" ? (
            <p className="flex flex-wrap gap-1.5">
              {recurso.variaveis.map((nome) => (
                <code key={nome} className="rounded-sm bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-text">
                  {nome}
                </code>
              ))}
            </p>
          ) : null}
          {mostrarQuemDecide ? (
            <p className="text-xs">
              {traduzir(ROTULO_DE_QUEM_DECIDE[recurso.quemDecide], idioma)} ·{" "}
              {traduzir(ROTULO_DO_PADRAO[recurso.padrao], idioma)}
            </p>
          ) : null}
        </div>
      }
      controle={
        ajustar ? (
          <Button asChild size="sm" variant="outline">
            <Link href={ajustar} aria-label={`${traduzir("Ajustar", idioma)}: ${traduzir(recurso.nome, idioma)}`}>
              {traduzir("Ajustar", idioma)}
            </Link>
          </Button>
        ) : null
      }
    />
  );
}
