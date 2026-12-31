"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { AcessoRecente } from "@/lib/auth/acessos-recentes";

export function useMemberLogins(userId: string) {
  return useQuery({
    queryKey: ["team", "logins", userId],
    queryFn: async () => apiClient.get<{ data: AcessoRecente[] }>(`/api/v1/team/${userId}/logins`),
  });
}
