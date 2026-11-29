"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";

/** Os setores e os números a que a pessoa logada está ligada (`/attendants/me/escopo`). */
export interface MeuEscopo {
  sector_ids: string[];
  channel_session_ids: string[];
}

export function useMeuEscopo(ligado = true) {
  return useQuery({
    queryKey: ["team", "meu-escopo"],
    enabled: ligado,
    queryFn: async () => (await apiClient.get<{ data: MeuEscopo }>("/api/v1/attendants/me/escopo")).data,
    staleTime: 30_000,
  });
}
