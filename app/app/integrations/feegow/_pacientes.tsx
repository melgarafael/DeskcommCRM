"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Panel, Pick } from "../_ui";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";

export function PacientesFeegow({ configurado }: { configurado: boolean }) {
  const t = useT();
  const [tipo, setTipo] = useState("cpf");
  const [pacientes, setPacientes] = useState<{ patient_id: number; nome: string }[] | null>(null);
  const [erro, setErro] = useState("");
  const [buscando, setBuscando] = useState(false);

  async function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const valor = new FormData(event.currentTarget).get("valor");
    setBuscando(true);
    setPacientes(null);
    setErro("");
    try {
      const resposta = await fetch("/api/v1/integrations/feegow/pacientes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tipo, valor }),
      });
      const json = await resposta.json();
      if (!resposta.ok)
        throw new Error(json.error?.message ?? t("Não foi possível buscar pacientes."));
      setPacientes(json.data);
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : t("Não foi possível buscar pacientes."));
    } finally {
      setBuscando(false);
    }
  }

  return (
    <Panel
      title={t("Pacientes do Feegow")}
      description={t("Busque pelo CPF, telefone com DDD ou dia do aniversário.")}
    >
      {configurado ? (
        <form className="flex flex-wrap items-end gap-3" onSubmit={buscar}>
          <Pick
            label={t("Buscar por")}
            value={tipo}
            disabled={buscando}
            placeholder=""
            onChange={(event) => {
              setTipo(event.target.value);
              setPacientes(null);
              setErro("");
            }}
            options={[
              { value: "cpf", label: "CPF" },
              { value: "telefone", label: t("Telefone") },
              { value: "aniversariantes", label: t("Aniversariantes") },
            ]}
          />
          <Field
            label={
              tipo === "cpf"
                ? "CPF"
                : tipo === "telefone"
                  ? t("Telefone com DDD")
                  : t("Data do aniversário")
            }
          >
            <Input
              key={tipo}
              name="valor"
              type={tipo === "aniversariantes" ? "date" : "text"}
              inputMode="numeric"
              maxLength={24}
              required
              disabled={buscando}
            />
          </Field>
          <Button type="submit" disabled={buscando}>
            {buscando ? t("Buscando…") : t("Buscar pacientes")}
          </Button>
        </form>
      ) : (
        <p>{t("Salve a conexão na aba Configuração para buscar pacientes.")}</p>
      )}
      {erro && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          {erro}
        </p>
      )}
      {pacientes && (
        <div aria-live="polite">
          {pacientes.length === 0 ? (
            <p>{t("Nenhum paciente encontrado.")}</p>
          ) : (
            <ul className="divide-y rounded-lg border px-4">
              {pacientes.map((paciente) => (
                <li key={paciente.patient_id} className="py-3">
                  <p className="font-medium">{paciente.nome}</p>
                  <p className="text-muted-foreground">
                    {t("ID no Feegow")} {paciente.patient_id}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}
