"use client";

import { RadioField } from "@/components/ui/checkbox";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { usePreviaDaRotina } from "@/hooks/trabalhadores/consultas";
import { EVENTOS_DE_ROTINA, type EventoDeRotina } from "@/lib/trabalhadores/contratos";
import { LIMIAR_DO_EVENTO, gatilhoSchema, type Gatilho } from "@/lib/trabalhadores/respostas";

import { useFormato } from "./pecas";
import { EVENTO_DE_ROTINA } from "./rotulos";

const DIAS = [1, 2, 3, 4, 5, 6, 0] as const;
/** 2023-01-01 foi domingo: o nome do dia sai do idioma, não de uma lista nossa. */
export function nomeDoDia(diaDaSemana: number, tag: string): string {
  return new Date(Date.UTC(2023, 0, 1 + diaDaSemana)).toLocaleDateString(tag, { weekday: "long", timeZone: "UTC" });
}

const UNIDADE: Record<"dias" | "minutos" | "percentual", string> = {
  dias: "Depois de quantos dias",
  minutos: "Depois de quantos minutos",
  percentual: "Variação mínima, em %",
};

export const gatilhoInicial = (fuso: string): Gatilho => ({
  gatilho: "horario",
  periodicidade: "semanal",
  dia_semana: 1,
  hora: "08:00",
  fuso,
});

function gatilhoDeEvento(evento: EventoDeRotina): Gatilho {
  const limiar = LIMIAR_DO_EVENTO[evento];
  return { gatilho: "evento", evento, parametros: limiar && !limiar.daEmpresa ? { [limiar.chave]: limiar.padrao } : {} };
}

export function gatilhoPronto(g: Gatilho): boolean {
  if (!gatilhoSchema.safeParse(g).success) return false;
  if (g.gatilho === "horario") return g.periodicidade === "diaria" || g.dia_semana !== null;
  const limiar = LIMIAR_DO_EVENTO[g.evento];
  if (!limiar) return true;
  const v = g.parametros[limiar.chave];
  if (v === undefined && limiar.daEmpresa) return true;
  return typeof v === "number" && v >= limiar.min && v <= limiar.max;
}

/** Quando a rotina roda: por horário, com as próximas datas, ou quando algo acontece. */
export function CamposDoGatilho({ valor, aoMudar }: { valor: Gatilho; aoMudar: (g: Gatilho) => void }) {
  const { t, tag, fuso } = useFormato();
  const limiar = valor.gatilho === "evento" ? LIMIAR_DO_EVENTO[valor.evento] : undefined;
  return (
    <fieldset className="space-y-4">
      <legend className="mb-2 text-sm font-medium">{t("Quando rodar")}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <RadioField
          name="gatilho"
          label={t("Em um horário")}
          checked={valor.gatilho === "horario"}
          onChange={() => aoMudar(gatilhoInicial(fuso))}
        />
        <RadioField
          name="gatilho"
          label={t("Quando algo acontecer")}
          checked={valor.gatilho === "evento"}
          onChange={() => aoMudar(gatilhoDeEvento("negocio_parado"))}
        />
      </div>
      {valor.gatilho === "horario" ? (
        <>
          <FieldRow cols={3}>
            <Field label={t("Frequência")}>
              <NativeSelect
                value={valor.periodicidade}
                onChange={(e) =>
                  aoMudar(
                    e.target.value === "semanal"
                      ? { ...valor, periodicidade: "semanal", dia_semana: valor.dia_semana ?? 1 }
                      : { ...valor, periodicidade: "diaria", dia_semana: null },
                  )
                }
              >
                <option value="semanal">{t("Toda semana")}</option>
                <option value="diaria">{t("Todos os dias")}</option>
              </NativeSelect>
            </Field>
            {valor.periodicidade === "semanal" ? (
              <Field label={t("Dia")}>
                <NativeSelect
                  value={String(valor.dia_semana ?? 1)}
                  onChange={(e) => aoMudar({ ...valor, dia_semana: Number(e.target.value) })}
                >
                  {DIAS.map((d) => (
                    <option key={d} value={d}>
                      {nomeDoDia(d, tag)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            ) : null}
            <Field label={t("Horário")}>
              <Input type="time" value={valor.hora} onChange={(e) => aoMudar({ ...valor, hora: e.target.value })} />
            </Field>
          </FieldRow>
          <Proximas gatilho={valor} />
        </>
      ) : (
        <FieldRow cols={2}>
          <Field label={t("O que precisa acontecer")}>
            <NativeSelect
              value={valor.evento}
              onChange={(e) => aoMudar(gatilhoDeEvento(e.target.value as EventoDeRotina))}
            >
              {EVENTOS_DE_ROTINA.map((ev) => (
                <option key={ev} value={ev}>
                  {t(EVENTO_DE_ROTINA[ev])}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {limiar ? (
            <Field
              label={t(UNIDADE[limiar.chave])}
              description={limiar.daEmpresa ? t("Em branco, vale a espera longa da configuração, com o ajuste de cada canal.") : undefined}
            >
              <Input
                type="number"
                inputMode="numeric"
                min={limiar.min}
                max={limiar.max}
                value={String(valor.parametros[limiar.chave] ?? "")}
                onChange={(e) =>
                  aoMudar({
                    ...valor,
                    parametros: e.target.value === "" ? {} : { [limiar.chave]: Number(e.target.value) },
                  })
                }
              />
            </Field>
          ) : null}
        </FieldRow>
      )}
    </fieldset>
  );
}

function Proximas({ gatilho }: { gatilho: Extract<Gatilho, { gatilho: "horario" }> }) {
  const { t, tag } = useFormato();
  const previa = usePreviaDaRotina(gatilho);
  if (previa.isError) {
    return <p className="text-xs text-text-muted">{t("Não foi possível calcular as próximas datas. Você pode salvar assim mesmo.")}</p>;
  }
  if (!previa.data || previa.data.proximas.length === 0) return null;
  return (
    <div className="text-xs text-text-muted" aria-live="polite">
      <p>{t("Próximas vezes")}</p>
      <ul className="mt-1 space-y-1">
        {previa.data.proximas.map((p) => (
          <li key={p}>
            {new Date(p).toLocaleString(tag, {
              weekday: "long",
              day: "numeric",
              month: "long",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: gatilho.fuso,
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}
