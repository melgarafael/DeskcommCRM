"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";

import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import type { EventoDaEstreia } from "@/lib/recados/estreia";
import type { PainelDosRecados } from "@/lib/recados/painel";
import type { OrigemDaEscolha } from "@/lib/recados/preferencias";

import { pedidoDeChaves, type TipoDeChave } from "./regras";

const ROTA = "/api/v1/system/recados";
export const CONSULTA_DOS_RECADOS = ["recados"] as const;

/**
 * O painel dos recados. Sem `refetchInterval` de propósito: a tela promete que
 * o sistema só busca "quando você abre o sistema", e uma aba esquecida aberta
 * batendo de 5 em 5 minutos faria da promessa uma meia-verdade.
 */
export function useRecados() {
  // A casca (faixa e ícone) busca antes de a página de Configurações › Recados
  // hidratar, e as duas leem a mesma chave (ver `useConsultaDepoisDeMontar`).
  return useConsultaDepoisDeMontar(
    useQuery({
      queryKey: CONSULTA_DOS_RECADOS,
      queryFn: async () => (await apiClient.get<{ data: PainelDosRecados }>(ROTA)).data,
      staleTime: 5 * 60_000,
    }),
    true,
  );
}

export interface AcoesDosRecados {
  estreia(evento: EventoDaEstreia): Promise<void>;
  chaves(chaves: Record<TipoDeChave, boolean>, origem: OrigemDaEscolha): Promise<void>;
  faixa(evento: "exibida" | "encerrada", ids: readonly string[]): Promise<void>;
  marcas(marcas: Record<string, "visto" | "dispensado">): Promise<void>;
}

/** As escritas. Cada uma relê o painel ao fim: quem decide o que a tela mostra é o servidor. */
export function useAcoesDosRecados(): AcoesDosRecados {
  const consultas = useQueryClient();
  return useMemo(() => {
    const reler = () => consultas.invalidateQueries({ queryKey: CONSULTA_DOS_RECADOS });
    return {
      async estreia(evento) {
        await apiClient.post(`${ROTA}/estreia`, { evento });
        await reler();
      },
      async chaves(chaves, origem) {
        // O que a tela mostrava é o que está no cache: é contra ele que o gesto se mede.
        const pedido = pedidoDeChaves(chaves, consultas.getQueryData<PainelDosRecados>(CONSULTA_DOS_RECADOS)?.preferencias);
        try {
          // Nada a mudar: não há escolha a gravar, só a releitura logo abaixo.
          if (Object.keys(pedido).length > 0) await apiClient.patch(`${ROTA}/preferencias`, { ...pedido, origem });
        } finally {
          // Também na recusa: um 409 quer dizer que a tela estava mostrando uma
          // chave que o servidor travou depois.
          await reler();
        }
      },
      async faixa(evento, ids) {
        await apiClient.post(`${ROTA}/faixa`, { evento, ids });
        await reler();
      },
      async marcas(marcas) {
        await apiClient.patch(`${ROTA}/marcas`, { marcas });
        await reler();
      },
    };
  }, [consultas]);
}

export type VistaDosRecados =
  | { readonly tipo: "lista" }
  | { readonly tipo: "recado"; readonly id: string }
  | { readonly tipo: "apresentacao" };

/**
 * A gaveta é uma só e mora no cabeçalho; quem a abre está em três lugares (o
 * ícone, a faixa do topo, a página de Configurações), em subárvores diferentes.
 * Um valor de módulo com assinantes resolve sem contexto novo na casca.
 */
let vista: VistaDosRecados | null = null;
const ouvintes = new Set<() => void>();

let abridor: Element | null = null;

export function abrirRecados(nova: VistaDosRecados | null): void {
  if (vista === null && nova !== null) abridor = document.activeElement;
  vista = nova;
  for (const ouvinte of ouvintes) ouvinte();
}

/** Quem tinha o foco quando a gaveta abriu — se ainda estiver na tela. */
export function quemAbriuOsRecados(): HTMLElement | null {
  return abridor instanceof HTMLElement && abridor.isConnected ? abridor : null;
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

export function useVistaDosRecados(): VistaDosRecados | null {
  return useSyncExternalStore(
    assinar,
    () => vista,
    () => null,
  );
}

const CHAVE_DA_RECUSA_VISTA = "recados:recusa-vista";

function recusaVista(): boolean {
  try {
    return window.sessionStorage.getItem(CHAVE_DA_RECUSA_VISTA) !== null;
  } catch {
    // Armazenamento bloqueado (navegação privada): o ponto de erro do ícone
    // fica aceso até a recusa passar, que é o lado seguro de errar.
    return false;
  }
}

/** A gaveta foi aberta com o aviso de arquivo recusado à vista: o ponto de erro do ícone apaga nesta sessão. */
export function marcarRecusaVista(): void {
  try {
    window.sessionStorage.setItem(CHAVE_DA_RECUSA_VISTA, "1");
  } catch {
    // Mesmo caso de `recusaVista`: sem onde gravar, o ponto continua aceso.
    return;
  }
  for (const ouvinte of ouvintes) ouvinte();
}

export function useRecusaVista(): boolean {
  return useSyncExternalStore(assinar, recusaVista, () => false);
}
