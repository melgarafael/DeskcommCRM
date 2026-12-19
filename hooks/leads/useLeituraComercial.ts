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

export function useLeituraComercial(): { itens: LeituraComercial[] } {
  const [itens, setItens] = useState<LeituraComercial[]>([]);

  useEffect(() => {
    let vivo = true;
    try {
      const pedido = apiClient.get<{ data: RespostaDaLeitura }>(
        "/api/v1/leads/leitura-comercial?limite=200",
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
  }, []);

  return { itens };
}
