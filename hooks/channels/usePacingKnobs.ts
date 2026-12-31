"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import type { PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import type { SpinningKnobs } from "@/lib/agent-engine/spinning/defaults";
import type { ChannelKnobsRow, PacingKnobsUpdate } from "@/lib/ai/pacing-knobs";

export interface PacingSessionLite {
  id: string;
  waha_session_name: string | null;
  display_name: string | null;
  phone_number: string | null;
  status: string | null;
  daily_message_limit: number | null;
}

/** Estado do aquecimento, já calculado no servidor (a tela não recalcula a regra). */
export interface PacingWarmupView {
  number_activated_at: string | null;
  age_days: number;
  skipped: boolean;
  /** Teto de HOJE pelo aquecimento; null = sem teto (número formado ou aquecimento pulado). */
  cap_today: number | null;
}

/**
 * Gate de repetição do número (#4943): o que o motor aplica hoje e até onde a
 * ficha pode mexer. `effective` vai no placeholder — campo vazio é ESTE número,
 * não um "padrão" que a tela não conhece.
 */
export interface PacingSpinningView {
  effective: SpinningKnobs;
  defaults: SpinningKnobs;
  bounds: {
    windowSize: { min: number; max: number };
    similarityThreshold: { min: number; max: number };
    repetitionThreshold: { min: number; max: number };
  };
}

export interface PacingKnobsItem {
  channel_session: PacingSessionLite;
  effective: PacingKnobs;
  warmup: PacingWarmupView;
  /** Gate de repetição do número (#4943) — ver `PacingSpinningView`. */
  spinning: PacingSpinningView;
  overrides: ChannelKnobsRow | null;
  defaults: PacingKnobs;
  bounds: {
    intervalMaxMs: number;
    msPorCaractereMax: number;
    atrasoMaximoMsMax: number;
    hourLastStart: number;
    hourEnd: number;
    daily_limit: { min: number; max: number };
  };
}

/** Knobs anti-ban por conexão (Operação Visível F2ii) — GET /api/v1/ai/pacing. */
export function usePacingKnobs(enabled = true) {
  return useQuery({
    queryKey: ["pacing-knobs"],
    enabled,
    queryFn: () =>
      apiClient.get<{ data: { items: PacingKnobsItem[] } }>("/api/v1/ai/pacing").then((r) => r.data),
  });
}

export function useUpdatePacingKnobs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PacingKnobsUpdate) => apiClient.put("/api/v1/ai/pacing", body),
    onSettled: () => qc.invalidateQueries({ queryKey: ["pacing-knobs"] }),
  });
}
