"use client";
import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { atualizarTopoDoInbox, type AdminInboxFilters } from "@/hooks/useAdminInbox";

/** De quanto em quanto tempo, no máximo, a lista relê o topo. */
export const INTERVALO_DA_LISTA_MS = 5_000;

/**
 * Escuta TODA mensagem nova da instalação (o administrador vê todas as empresas) e
 * atualiza a lista em lote.
 *
 * Aqui o volume é a soma de todas as empresas. Invalidar a lista a cada mensagem
 * relia todas as páginas já carregadas, e gravava uma linha de auditoria por
 * página: com 100 empresas conversando, várias requisições por segundo com a tela
 * só aberta. Agora uma rajada vira UMA leitura do topo a cada 5 segundos. A
 * conversa aberta continua na hora, e só quando a mensagem é dela.
 */
export function useAdminInboxRealtime(filters: AdminInboxFilters, conversaAberta?: string) {
  const qc = useQueryClient();
  const espera = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filtros = useRef(filters);
  useEffect(() => {
    filtros.current = filters;
  }, [filters]);
  useEffect(
    () => () => {
      if (espera.current) clearTimeout(espera.current);
    },
    [],
  );

  const onChange = useCallback(
    (payload: unknown) => {
      const conversa = (payload as { new?: { conversation_id?: string } })?.new?.conversation_id;
      if (conversaAberta && conversa === conversaAberta) {
        void qc.invalidateQueries({ queryKey: ["admin", "inbox", conversaAberta] });
      }
      if (espera.current) return;
      espera.current = setTimeout(() => {
        espera.current = null;
        // Falha aqui não apaga a lista: a próxima mensagem tenta de novo.
        void atualizarTopoDoInbox(qc, filtros.current).catch(() => undefined);
      }, INTERVALO_DA_LISTA_MS);
    },
    [qc, conversaAberta],
  );

  return useRealtimeChannel({
    name: "admin-inbox-realtime",
    postgresChanges: {
      event: "INSERT",
      schema: "public",
      table: "messages",
      // Sem filtro de empresa: o administrador da plataforma vê todas.
    },
    onChange,
    enabled: true,
    queryKeys: [["admin", "inbox"]],
  });
}
