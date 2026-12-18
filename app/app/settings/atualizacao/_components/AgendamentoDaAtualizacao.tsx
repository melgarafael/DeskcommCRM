"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { CHAVE_DO_AVISO_DE_ATUALIZACAO } from "@/hooks/system/useAtualizacaoAgendada";
import { useFusoLocal, useHorarioLocal } from "@/hooks/system/useHorarioLocal";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import {
  ANTECEDENCIA_MAXIMA_MS,
  ANTECEDENCIA_MINIMA_MS,
  type AgendamentoDaTela,
} from "@/lib/system/agendamento-contrato";

const MINUTO_MS = 60_000;

const dois = (n: number) => String(n).padStart(2, "0");

/** O valor que o `<input type="datetime-local">` entende (`2026-12-20T15:30`), no fuso de quem olha. */
export function paraCampoLocal(d: Date): string {
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}T${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

/**
 * O instante do campo como ISO COM o deslocamento do fuso de quem escolheu
 * (`2026-12-20T15:30:00-03:00`), que é o que a rota exige. `null` quando o campo
 * está vazio ou não é uma data.
 */
export function isoComOffset(valorDoCampo: string): string | null {
  const d = new Date(valorDoCampo);
  if (!valorDoCampo || Number.isNaN(d.getTime())) return null;
  const deslocamento = -d.getTimezoneOffset();
  const sinal = deslocamento >= 0 ? "+" : "-";
  const abs = Math.abs(deslocamento);
  return `${paraCampoLocal(d)}:00${sinal}${dois(Math.floor(abs / 60))}:${dois(abs % 60)}`;
}

function mensagemDoErro(err: unknown, t: (texto: string) => string, padrao: string): string | null {
  // O código desta sessão venceu: "tente de novo" não resolve; leva ao desafio.
  if (err instanceof ApiError && err.code === "mfa_required") {
    irAoDesafioDeMfa();
    return null;
  }
  // 409 e 422 são estado de negócio ("já está em dia", "horário fora do limite"):
  // a API já escreveu a frase em português, e ela é a explicação certa.
  if (err instanceof ApiError && (err.status === 409 || err.status === 422)) return t(err.message);
  return padrao;
}

function useInvalidarAtualizacao() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["system-version"] });
    void queryClient.invalidateQueries({ queryKey: CHAVE_DO_AVISO_DE_ATUALIZACAO });
  };
}

/**
 * Agendar (ou trocar o horário de) uma atualização.
 *
 * O campo trabalha no fuso do navegador de quem agenda, e a tela o diz ao lado:
 * quem está em outro fuso que o do servidor não precisa fazer conta. O envio
 * leva o instante com o deslocamento explícito. Os limites (30 minutos a 30
 * dias) são os do servidor, que é quem decide; aqui eles só poupam a viagem e
 * aparecem no próprio campo.
 */
export function FormularioDeAgendamento({
  inicial,
  aoConcluir,
  aoVoltar,
}: {
  /** Horário atual do agendamento (ISO), quando se está TROCANDO o horário. */
  inicial?: string;
  aoConcluir?: () => void;
  aoVoltar?: () => void;
}) {
  const t = useT();
  const invalidar = useInvalidarAtualizacao();
  const [valor, setValor] = useState(() => (inicial ? paraCampoLocal(new Date(inicial)) : ""));
  const [erro, setErro] = useState<string | null>(null);
  // O relógio anda: os limites do campo acompanham em vez de envelhecer na tela.
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setAgora(Date.now()), MINUTO_MS);
    return () => clearInterval(id);
  }, []);

  const minimo = paraCampoLocal(
    new Date(Math.ceil((agora + ANTECEDENCIA_MINIMA_MS) / MINUTO_MS) * MINUTO_MS),
  );
  const maximo = paraCampoLocal(
    new Date(Math.floor((agora + ANTECEDENCIA_MAXIMA_MS) / MINUTO_MS) * MINUTO_MS),
  );
  const fuso = useFusoLocal();

  const agendar = useMutation({
    mutationFn: async (scheduledAt: string) =>
      apiClient.put("/api/v1/system/update/schedule", { scheduled_at: scheduledAt }),
    onSuccess: () => {
      setErro(null);
      invalidar();
      aoConcluir?.();
    },
    onError: (err) =>
      setErro(
        mensagemDoErro(
          err,
          t,
          t("Não consegui agendar a atualização. Tente de novo em instantes."),
        ),
      ),
  });

  const enviar = () => {
    const iso = isoComOffset(valor);
    if (!iso) return;
    // O relógio de AGORA, e não o do último tique: o campo pode ter ficado aberto.
    const antecedencia = Date.parse(iso) - Date.now();
    if (antecedencia < ANTECEDENCIA_MINIMA_MS) {
      return setErro(t("Agende com pelo menos 30 minutos de antecedência."));
    }
    if (antecedencia > ANTECEDENCIA_MAXIMA_MS) {
      return setErro(t("Agende com no máximo 30 dias de antecedência."));
    }
    setErro(null);
    agendar.mutate(iso);
  };

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="agendamento-da-atualizacao">{t("Data e hora do início")}</Label>
          <Input
            id="agendamento-da-atualizacao"
            type="datetime-local"
            value={valor}
            min={minimo}
            max={maximo}
            onChange={(e) => setValor(e.target.value)}
            className="w-auto"
          />
        </div>
        <Button onClick={enviar} disabled={!valor || agendar.isPending}>
          {agendar.isPending ? t("Agendando…") : inicial ? t("Salvar novo horário") : t("Agendar")}
        </Button>
        {aoVoltar ? (
          <Button variant="outline" onClick={aoVoltar} disabled={agendar.isPending}>
            {t("Voltar")}
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-muted-foreground" data-testid="fuso-do-agendamento">
        {t("Horário no fuso do seu navegador:")} {fuso}.{" "}
        {t("Escolha um horário entre 30 minutos e 30 dias a partir de agora.")}
      </p>
      <p className="mt-3 text-sm text-muted-foreground">
        {t(
          "A atualização começa em até 5 minutos depois do horário escolhido, e todos os usuários serão avisados.",
        )}{" "}
        {t(
          "Se o servidor tiver uma janela de manutenção configurada, a atualização só começa quando essa janela abrir.",
        )}
      </p>
      {erro && (
        <p className="mt-3 text-sm text-error-fg" role="alert">
          {erro}
        </p>
      )}
    </div>
  );
}

/** O agendamento que existe: horário, versão travada, adiamento e atraso, com as duas saídas. */
export function AgendamentoMarcado({ agendamento }: { agendamento: AgendamentoDaTela }) {
  const t = useT();
  const horario = useHorarioLocal();
  const invalidar = useInvalidarAtualizacao();
  const [trocando, setTrocando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const cancelar = useMutation({
    mutationFn: async () => apiClient.delete("/api/v1/system/update/schedule"),
    onSuccess: () => {
      setErro(null);
      invalidar();
    },
    onError: (err) =>
      setErro(
        mensagemDoErro(
          err,
          t,
          t("Não consegui cancelar o agendamento. Tente de novo em instantes."),
        ),
      ),
  });

  const versao = agendamento.to_version.replace(/^v/i, "");
  const adiamento = frasesDoAdiamento(agendamento.deferred_reason, t);
  const titulo = t("Atualização agendada para {quando} (versão {versao})")
    .replace("{quando}", horario(agendamento.scheduled_at))
    .replace("{versao}", versao);

  return (
    <div
      className="rounded-md border border-sky-300 bg-sky-50 p-4 text-sm text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-50"
      data-testid="atualizacao-marcada"
    >
      <h2 className="font-semibold">{titulo}</h2>

      {agendamento.newer_version_available ? (
        <p className="mt-2" data-testid="agendamento-versao-mais-nova">
          {t(
            "Já há uma versão mais nova que a agendada. Para instalá-la, cancele este agendamento e agende de novo.",
          )}
        </p>
      ) : null}

      {agendamento.overdue ? (
        <p className="mt-2 font-medium" data-testid="agendamento-atrasado">
          {t("O horário agendado já passou e a atualização não começou.")}{" "}
          {adiamento ??
            t(
              "Confira se o servidor está ligado e se a janela de manutenção configurada permite atualizar.",
            )}
        </p>
      ) : adiamento ? (
        <p className="mt-2" data-testid="agendamento-adiado">
          {adiamento}
        </p>
      ) : null}

      {trocando ? (
        <div className="mt-3">
          <FormularioDeAgendamento
            inicial={agendamento.scheduled_at}
            aoConcluir={() => setTrocando(false)}
            aoVoltar={() => setTrocando(false)}
          />
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => setTrocando(true)} disabled={cancelar.isPending}>
            {t("Trocar horário")}
          </Button>
          <Button variant="outline" onClick={() => cancelar.mutate()} disabled={cancelar.isPending}>
            {cancelar.isPending ? t("Cancelando…") : t("Cancelar agendamento da atualização")}
          </Button>
        </div>
      )}
      {erro && (
        <p className="mt-3 text-sm text-error-fg" role="alert">
          {erro}
        </p>
      )}
    </div>
  );
}

/** O motivo do adiamento em frase de gente; `null` quando nada o impede. */
function frasesDoAdiamento(motivo: string | null, t: (texto: string) => string): string | null {
  switch (motivo) {
    case null:
      return null;
    case "identity_unconfirmed":
      return t("A atualização está esperando o servidor confirmar a execução dos serviços.");
    case "compare_failed":
      return t(
        "A atualização está esperando o servidor conseguir comparar a versão instalada com a publicada.",
      );
    case "run_in_progress":
      return t("A atualização está esperando outra atualização em andamento terminar.");
    case "extension_preparing":
      return t("A atualização está esperando uma extensão terminar de ser preparada.");
    default:
      // Um motivo que esta tela ainda não conhece não pode sumir: o admin precisa
      // saber que o início foi adiado.
      return t("O início da atualização foi adiado e será tentado de novo em alguns minutos.");
  }
}
