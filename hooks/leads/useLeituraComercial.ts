"use client";
import { useEffect, useState } from "react";

import { apiClient } from "@/lib/api/client";
import type { LeituraComercial } from "@/lib/leads/leitura-comercial";

/**
 * A leitura comercial da organização, pelo MESMO caminho que a tela usa: a rota
 * `GET /api/v1/leads/leitura-comercial` (gestor, sessão de navegador).
 *
 * Sem provider de react-query de propósito: o dossiê é montado por dezenas de
 * testes que só dublam os hooks que já conhecem, e um `useQuery` novo exigiria
 * provider em cada um. A busca é somente leitura; falha (403 para quem não é
 * gestor, rede) vira lista vazia — a tela simplesmente não mostra a leitura.
 */
export interface RespostaDaLeitura {
  itens: LeituraComercial[];
  gerado_em: string;
  modo: "somente_leitura";
}

/**
 * - sem argumento: a lista da organização (o Radar), até o teto da rota;
 * - com o id: só aquele negócio (o dossiê), mesmo que ele não caiba na lista;
 * - `null`: não busca (a gaveta fechada).
 */
export function useLeituraComercial(leadId?: string | null): { itens: LeituraComercial[] } {
  const [itens, setItens] = useState<LeituraComercial[]>([]);

  useEffect(() => {
    if (leadId === null) return;
    let vivo = true;
    try {
      const pedido = apiClient.get<{ data: RespostaDaLeitura }>(
        leadId === undefined
          ? "/api/v1/leads/leitura-comercial?limite=200"
          : `/api/v1/leads/leitura-comercial?lead_id=${encodeURIComponent(leadId)}`,
      );
      Promise.resolve(pedido)
        .then((r) => {
          if (!vivo) return;
          const lista = r?.data?.itens;
          if (Array.isArray(lista)) setItens(lista);
        })
        .catch(() => undefined);
    } catch {
      // Sem leitura disponível a tela segue como antes (sem bloco).
    }
    return () => {
      vivo = false;
    };
  }, [leadId]);

  return { itens };
}
