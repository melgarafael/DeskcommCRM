"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Panel, Pick } from "../_ui";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { nomeDaSituacao } from "@/lib/feegow/situacoes";

type Agenda = {
  situacoes?: { id: number; status: string }[];
  vagas: { horario: string }[] | null;
  agenda: {
    consultas: { agendamento_id: number; horario: string; status_id: number }[];
    pode_haver_mais: boolean;
  } | null;
};

export function AgendaFeegow({
  configurada,
  hoje,
  unidade,
  temPadrao,
}: {
  configurada: boolean;
  hoje: string;
  unidade?: number;
  temPadrao: boolean;
}) {
  const t = useT();
  const [dia, setDia] = useState(hoje);
  const [consulta, setConsulta] = useState<{ dia: string; dados: Agenda; geral: boolean } | null>(
    null,
  );
  const [erro, setErro] = useState("");
  const [buscando, setBuscando] = useState(false);

  const [selecionar, setSelecionar] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [opcoes, setOpcoes] = useState<{ id: number | string; nome: string }[][]>([]);
  const [carregando, setCarregando] = useState(false);
  const campos = ["local_id", "especialidade_id", "profissional_id", "procedimento_id"] as const;
  const labels = [t("Local"), t("Especialidade"), t("Profissional"), t("Consulta")] as const;

  async function carregar(escolhidos: string[]) {
    const categoria = ["locais", "especialidades", "profissionais", "procedimentos"][
      escolhidos.length
    ];
    if (!categoria) return;
    setCarregando(true);
    setErro("");
    try {
      const query = new URLSearchParams({ categoria });
      escolhidos.forEach((valor, indice) => {
        if (valor) query.set(campos[indice]!, valor);
      });
      const resp = await fetch(`/api/v1/integrations/feegow/catalogos?${query}`);
      const resultado = await resp.json();
      if (!resp.ok) throw new Error();
      const itens =
        categoria === "locais"
          ? resultado.data.filter(
              (item: { unidade_id: number | null }) => item.unidade_id === unidade,
            )
          : resultado.data;
      setOpcoes((anteriores) => [...anteriores.slice(0, escolhidos.length), itens]);
    } catch {
      setErro(t("Não foi possível carregar as opções do Feegow."));
    } finally {
      setCarregando(false);
    }
  }

  async function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const geral = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "geral";
    setBuscando(true);
    setErro("");
    setConsulta(null);
    try {
      const query = new URLSearchParams({ data: dia });
      if (geral) query.set("visao", "geral");
      else if (selecionar) ids.forEach((valor, indice) => query.set(campos[indice]!, valor));
      const resposta = await fetch(`/api/v1/integrations/feegow/agenda?${query}`);
      const json = await resposta.json();
      if (!resposta.ok) {
        setErro(json.error?.message ?? t("Não foi possível consultar a agenda."));
        return;
      }
      setConsulta({ dia, dados: json.data, geral });
    } catch {
      setErro(t("Conexão indisponível. Tente novamente."));
    } finally {
      setBuscando(false);
    }
  }

  return (
    <Panel
      title={t("Agenda Feegow")}
      description={t(
        "Consulte a agenda padrão ou selecione outra especialidade, profissional e consulta na unidade configurada.",
      )}
    >
      {!configurada ? (
        <p className="text-sm text-muted-foreground">
          {t("Salve a conexão na aba Configuração para consultar a agenda.")}
        </p>
      ) : (
        <form className="flex flex-wrap items-end gap-3" onSubmit={buscar}>
          <div className="w-full space-y-3">
            <Button
              type="button"
              variant="outline"
              disabled={carregando || buscando}
              onClick={() => {
                setSelecionar(!selecionar);
                setIds([]);
                setOpcoes([]);
                setConsulta(null);
                setErro("");
                if (!selecionar) void carregar([]);
              }}
            >
              {selecionar
                ? temPadrao
                  ? t("Usar agenda padrão")
                  : t("Limpar seleção")
                : t("Escolher local, especialidade, profissional e consulta")}
            </Button>
            {selecionar && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {labels.map((label, indice) => (
                  <Pick
                    key={label}
                    label={label}
                    value={ids[indice] ?? ""}
                    disabled={carregando || buscando || !opcoes[indice]}
                    placeholder={
                      opcoes[indice]?.length === 0 ? t("Nenhuma opção retornada") : t("Selecione…")
                    }
                    onChange={(event) => {
                      const valor = event.target.value;
                      const proximos = ids.slice(0, indice);
                      if (valor) proximos.push(valor);
                      setIds(proximos);
                      setOpcoes((atuais) => atuais.slice(0, indice + 1));
                      setConsulta(null);
                      if (valor) void carregar(proximos);
                    }}
                    options={(opcoes[indice] ?? []).map((item) => ({
                      value: String(item.id),
                      label: item.nome,
                    }))}
                  />
                ))}
              </div>
            )}
          </div>
          <Field label={t("Data da agenda")}>
            <Input
              type="date"
              value={dia}
              onChange={(event) => setDia(event.target.value)}
              required
              disabled={buscando}
            />
          </Field>
          <Button
            type="submit"
            disabled={
              buscando ||
              carregando ||
              (!temPadrao && !selecionar) ||
              (selecionar && ids.length !== campos.length)
            }
          >
            {buscando ? t("Consultando…") : t("Consultar agenda")}
          </Button>
          <Button type="submit" variant="outline" value="geral" disabled={buscando || carregando}>
            {t("Consultar agenda geral")}
          </Button>
        </form>
      )}
      {erro && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          {erro}
        </p>
      )}
      {consulta && (
        <div className="space-y-4 text-sm" aria-live="polite">
          <p className="font-medium">{consulta.dia.split("-").reverse().join("/")}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {!consulta.geral && (
              <section className="space-y-2 rounded-lg border p-4">
                <h3 className="font-semibold">{t("Horários disponíveis")}</h3>
                {consulta.dados.vagas === null ? (
                  <p>{t("Não foi possível carregar as vagas.")}</p>
                ) : consulta.dados.vagas.length === 0 ? (
                  <p>{t("Nenhuma vaga nesse dia.")}</p>
                ) : (
                  <ul className="flex flex-wrap gap-2">
                    {consulta.dados.vagas.map((item) => (
                      <li key={item.horario} className="rounded-md border px-2 py-1">
                        {item.horario.slice(0, 5)}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <section className="space-y-2 rounded-lg border p-4">
              <h3 className="font-semibold">{t("Agendamentos")}</h3>
              {consulta.dados.agenda === null ? (
                <p>{t("Não foi possível carregar as marcações.")}</p>
              ) : consulta.dados.agenda.consultas.length === 0 ? (
                <p>
                  {consulta.geral
                    ? t("Nenhum agendamento retornado para esta unidade.")
                    : t("Nenhum agendamento retornado para esse local.")}
                </p>
              ) : (
                <ul className="divide-y">
                  {consulta.dados.agenda.consultas.map((item) => (
                    <li key={item.agendamento_id} className="py-2">
                      {item.horario.slice(0, 5)} · {t("Protocolo")} {item.agendamento_id} ·{" "}
                      {nomeDaSituacao(item.status_id, consulta.dados.situacoes) ??
                        `${t("Situação")} ${item.status_id}`}
                    </li>
                  ))}
                </ul>
              )}
              {consulta.dados.agenda?.pode_haver_mais && (
                <p>{t("A API retornou o limite de registros desta consulta.")}</p>
              )}
            </section>
          </div>
        </div>
      )}
    </Panel>
  );
}
