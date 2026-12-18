"use client";

import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { waitConfigSchema } from "@/lib/followup/graph-schema";
import { MODOS_DE_ESPERA, opcoes, type ModoDeEspera } from "@/lib/followup/vocabulario";
import type { HorarioDaEspera } from "@/lib/followup/espera-no-horario";
import { useT } from "@/hooks/i18n/useT";

import { HorarioDaEsperaEditor } from "./HorarioDaEsperaEditor";
import { msToMin, minToMs, type ConfigOf } from "./shared";

export function WaitForm({
  config,
  onChange,
}: {
  config: ConfigOf<"wait">;
  onChange: (c: ConfigOf<"wait">) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<ModoDeEspera>(config.mode);
  const [durationMin, setDurationMin] = useState(
    config.mode === "fixed" ? msToMin(config.duration_ms) : 10,
  );
  const [minMin, setMinMin] = useState(config.mode === "smart" ? msToMin(config.min_ms) : 5);
  const [maxMin, setMaxMin] = useState(config.mode === "smart" ? msToMin(config.max_ms) : 60);
  const [guidance, setGuidance] = useState(config.mode === "smart" ? (config.guidance ?? "") : "");
  // #5346 — a espera por data: o campo do funil e o deslocamento em dias,
  // assinado como o `dias` do gatilho de data (positivo = antes da data).
  const [campoKey, setCampoKey] = useState(config.mode === "until_lead_date" ? (config.key ?? "") : "");
  const [offsetDias, setOffsetDias] = useState(
    config.mode === "until_lead_date" ? (config.offset_dias ?? 0) : 0,
  );
  const [horario, setHorario] = useState<HorarioDaEspera | null>(
    config.mode !== "smart" ? (config.ate_o_horario ?? null) : null,
  );
  const [error, setError] = useState<string | null>(null);

  // ⚠️ O QUE ESTE FORMULÁRIO NÃO EDITA, ELE CONSERVA. `commit` remontava a
  // config só com o que a tela mostra, e qualquer campo sem controle aqui
  // sumia no primeiro clique: `immune_to_reply` (a espera imune, que o grafo
  // importado ou montado por modelo traz) virava espera comum ao mudar a
  // duração. Ela não tem controle nesta tela; continua viajando intacta.
  const imune = config.mode !== "smart" && config.immune_to_reply === true;

  const commit = (next: {
    mode: ModoDeEspera;
    durationMin: number;
    minMin: number;
    maxMin: number;
    guidance: string;
    campoKey: string;
    offsetDias: number;
    horario: HorarioDaEspera | null;
  }) => {
    const candidate =
      next.mode === "fixed"
        ? {
            mode: "fixed" as const,
            duration_ms: minToMs(next.durationMin),
            ...(imune ? { immune_to_reply: true } : {}),
            ...(next.horario ? { ate_o_horario: next.horario } : {}),
          }
        : next.mode === "smart"
          ? {
              mode: "smart" as const,
              min_ms: minToMs(next.minMin),
              max_ms: minToMs(next.maxMin),
              ...(next.guidance.trim() ? { guidance: next.guidance } : {}),
            }
          : {
              mode: "until_lead_date" as const,
              // A chave vazia passa no rascunho de propósito (mesma régua de
              // `lead_date.key`): o painel grava a cada tecla, e quem digita o
              // nome do campo ainda não o terminou. Quem exige é o publish.
              ...(next.campoKey.trim() ? { key: next.campoKey.trim() } : {}),
              ...(next.offsetDias !== 0 ? { offset_dias: next.offsetDias } : {}),
              ...(imune ? { immune_to_reply: true } : {}),
              ...(next.horario ? { ate_o_horario: next.horario } : {}),
            };
    const parsed = waitConfigSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t("Configuração inválida."));
      return;
    }
    setError(null);
    onChange(parsed.data);
  };

  // `mode` faz parte do base: `commit` o exige, e sem ele os cinco `onChange`
  // que remontam a config por cima do base reprovavam no typecheck do build.
  const base = { mode, durationMin, minMin, maxMin, guidance, campoKey, offsetDias, horario };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="wait-mode">{t("Como calcular a espera")}</Label>
        <Select
          value={mode}
          onValueChange={(v) => {
            const next = v as ModoDeEspera;
            setMode(next);
            commit({ ...base, mode: next });
          }}
        >
          <SelectTrigger id="wait-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {opcoes(MODOS_DE_ESPERA).map(({ valor, rotulo }) => (
              <SelectItem key={valor} value={valor}>
                {t(rotulo)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {mode === "fixed" ? (
        <div className="space-y-2">
          <Label htmlFor="wait-duration">{t("Duração (minutos)")}</Label>
          <Input
            id="wait-duration"
            type="number"
            min={5}
            value={durationMin}
            onChange={(e) => {
              const v = Number(e.target.value);
              setDurationMin(v);
              commit({ ...base, durationMin: v });
            }}
          />
          <HorarioDaEsperaEditor
            value={horario}
            onChange={(h) => {
              setHorario(h);
              commit({ ...base, horario: h });
            }}
          />
        </div>
      ) : mode === "until_lead_date" ? (
        <div className="space-y-2">
          <Label htmlFor="wait-lead-date-key">{t("Campo de data do negócio")}</Label>
          <Input
            id="wait-lead-date-key"
            type="text"
            maxLength={60}
            placeholder={t("retomar_em")}
            value={campoKey}
            onChange={(e) => {
              setCampoKey(e.target.value);
              commit({ ...base, campoKey: e.target.value });
            }}
          />
          <p className="text-xs text-muted-fg">
            {t("A espera termina no dia desse campo no card. Para publicar, ele precisa ser um campo de data do funil.")}
          </p>
          <Label htmlFor="wait-lead-date-offset">{t("Dias antes da data (negativo = depois)")}</Label>
          <Input
            id="wait-lead-date-offset"
            type="number"
            min={-3650}
            max={3650}
            value={offsetDias}
            onChange={(e) => {
              const v = Math.trunc(Number(e.target.value) || 0);
              setOffsetDias(v);
              commit({ ...base, offsetDias: v });
            }}
          />
          <HorarioDaEsperaEditor
            value={horario}
            onChange={(h) => {
              setHorario(h);
              commit({ ...base, horario: h });
            }}
          />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="wait-min">{t("Mínimo (min)")}</Label>
              <Input
                id="wait-min"
                type="number"
                min={5}
                value={minMin}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setMinMin(v);
                  commit({ ...base, minMin: v });
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="wait-max">{t("Máximo (min)")}</Label>
              <Input
                id="wait-max"
                type="number"
                min={5}
                value={maxMin}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setMaxMin(v);
                  commit({ ...base, maxMin: v });
                }}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="wait-guidance">{t("Orientação (opcional)")}</Label>
            <Textarea
              id="wait-guidance"
              maxLength={500}
              value={guidance}
              onChange={(e) => {
                setGuidance(e.target.value);
                commit({ ...base, guidance: e.target.value });
              }}
            />
          </div>
        </>
      )}
      {error && <p className="text-xs text-error-fg">{error}</p>}
    </div>
  );
}
