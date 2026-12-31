"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

export function useUnlockMember() {
  const qc = useQueryClient();
  const t = useT();
  return useMutation({
    mutationFn: async (userId: string) => apiClient.post(`/api/v1/team/${userId}/unlock`, {}),
    onSuccess: () => {
      toast.success(t("Login destrancado. A pessoa já pode tentar a senha de novo."));
    },
    onError: (err) => showApiError(err),
    onSettled: () => qc.invalidateQueries({ queryKey: ["team"] }),
  });
}
