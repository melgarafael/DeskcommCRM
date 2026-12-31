"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

export function DestrancarLogin({ userId }: { userId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const chave = ["admin", "user", userId, "unlock"] as const;
  const rota = `/api/v1/admin/users/${userId}/unlock`;
  const { data } = useQuery({
    queryKey: chave,
    queryFn: () => apiClient.get<{ data: { login_locked: boolean } }>(rota),
  });
  const destrancar = useMutation({
    mutationFn: () => apiClient.post(rota, {}),
    onSuccess: () => toast.success(t("Login destrancado. A pessoa já pode tentar a senha de novo.")),
    onError: (err) => showApiError(err),
    onSettled: () => qc.invalidateQueries({ queryKey: chave }),
  });

  if (!data?.data.login_locked) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <Badge variant="warning">{t("Login trancado")}</Badge>
      <Button variant="outline" size="sm" disabled={destrancar.isPending} onClick={() => destrancar.mutate()}>
        {t("Destrancar")}
      </Button>
    </div>
  );
}
