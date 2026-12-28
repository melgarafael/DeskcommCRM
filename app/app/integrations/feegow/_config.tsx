"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { permissoesFeegow } from "@/lib/feegow/permissoes";
import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";
import type { AgendaSalva } from "@/lib/feegow/cliente";
import { Field, Pick } from "../_ui";

export function ConfiguracaoFeegow({
  agenda,
  habilitado,
  podeConsultar,
}: {
  agenda?: AgendaSalva;
  habilitado: boolean;
  podeConsultar: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [aguardando, setAguardando] = useState(false);
  const [mensagem, setMensagem] = useState("");
  const [erro, setErro] = useState(false);
  const [testando, setTestando] = useState(false);
  const [token, setToken] = useState("");
  const [unidade, setUnidade] = useState(agenda ? String(agenda.unidade_id) : "");
  const [unidades, setUnidades] = useState<{ id: number; nome: string }[] | null>(null);
  const [profissional, setProfissional] = useState(String(agenda?.agente_profissional_id ?? ""));
  const [profissionais, setProfissionais] = useState<{ id: number | string; nome: string }[]>([]);
  const [agendar, setAgendar] = useState(habilitado && Boolean(agenda?.agente_profissional_id));

  async function testar() {
    setTestando(true);
    setMensagem("");
    setErro(false);
    try {
      const resposta = await fetch("/api/v1/integrations/feegow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...(unidade && { unidade_id: Number(unidade) }) }),
      });
      const json = await resposta.json();
      if (!resposta.ok)
        throw new Error(json.error?.message ?? t("Não foi possível testar a conexão."));
      setUnidades(json.data.unidades);
      setProfissionais(json.data.profissionais ?? []);
      setMensagem(t("Conexão confirmada. Confira a unidade e salve a configuração."));
    } catch (error) {
      setErro(true);
      setMensagem(error instanceof Error ? error.message : t("Não foi possível testar a conexão."));
    } finally {
      setTestando(false);
    }
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = event.currentTarget;
    const camposForm = new FormData(formulario);
    setAguardando(true);
    setErro(false);
    setMensagem("");
    try {
      const resposta = await fetch("/api/v1/integrations/feegow", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          agente_pode_agendar: camposForm.has("agendar"),
          agenda: {
            unidade_id: Number(unidade),
            ...(profissional && { agente_profissional_id: Number(profissional) }),
            agenda_principal: camposForm.has("agenda_principal"),
            agente_pode_consultar: camposForm.has("consultar"),
            operacoes_catalogo: permissoesFeegow
              .filter(([id]) => camposForm.has(`operacao_${id}`))
              .map(([id]) => id),
            fuso: camposForm.get("fuso"),
          },
        }),
      });
      if (!resposta.ok) {
        setErro(true);
        setMensagem(t("Confira o token, os dados da agenda e seu acesso."));
        return;
      }
      setToken("");
      setMensagem(t("Configuração salva."));
      router.refresh();
    } catch {
      setErro(true);
      setMensagem(t("Conexão indisponível. Tente novamente."));
    } finally {
      setAguardando(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={salvar}>
      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-2 font-semibold">{t("Limite geral da clínica para o Feegow")}</legend>
        <p className="text-sm text-muted-foreground">
          {t(
            "Permita as operações disponíveis para os agentes da clínica. Cada agente tem sua própria seleção de ferramentas.",
          )}
        </p>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {permissoesFeegow.map(([id], indice) => (
            <label key={id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                name={`operacao_${id}`}
                defaultChecked={agenda?.operacoes_catalogo.includes(id) ?? false}
              />
              {t(permissoesFeegow[indice]![1])}
            </label>
          ))}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="consultar" defaultChecked={podeConsultar} />
            {t("Consultar datas e horários disponíveis")}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="agendar"
              checked={agendar}
              onChange={(e) => setAgendar(e.target.checked)}
            />
            {t("Agendar consulta particular")}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" disabled />
            {t("Consultar agenda geral (somente equipe)")}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" disabled />
            {t("Consultar aniversariantes (somente equipe)")}
          </label>
        </div>
      </fieldset>

      <div className="grid gap-4 lg:grid-cols-2">
        <Field label={t("Token da API do Feegow")}>
          <Input
            type="password"
            autoComplete="new-password"
            required={!agenda}
            maxLength={8192}
            value={token}
            disabled={aguardando || testando}
            placeholder={
              agenda ? t("Deixe em branco para manter o token salvo") : t("Cole o token de acesso")
            }
            onChange={(event) => {
              setToken(event.target.value);
              setUnidades(null);
              setProfissionais([]);
              setProfissional("");
              setAgendar(false);
              setMensagem("");
            }}
          />
        </Field>
        <div className="flex items-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={testando || aguardando || (!agenda && !token.trim())}
            onClick={() => void testar()}
          >
            {testando ? t("Testando…") : t("Testar conexão")}
          </Button>
        </div>
        <Pick
          label={t("Unidade padrão")}
          required
          value={unidade}
          onChange={(event) => {
            setUnidade(event.target.value);
            setProfissionais([]);
            setProfissional("");
            setAgendar(false);
          }}
          placeholder={t("Selecione após testar a conexão")}
          options={[
            ...(unidade && !unidades?.some((item) => String(item.id) === unidade)
              ? [{ value: unidade, label: `${t("Unidade salva")} · ID ${unidade}` }]
              : []),
            ...(unidades ?? []).map((item) => ({ value: String(item.id), label: item.nome })),
          ]}
        />
        <Pick
          label={t("Fuso da clínica")}
          name="fuso"
          defaultValue={agenda?.fuso ?? "America/Sao_Paulo"}
          required
          placeholder=""
          options={[
            ...(agenda?.fuso && !FUSOS_OFERECIDOS.some((item) => item.codigo === agenda.fuso)
              ? [{ value: agenda.fuso, label: agenda.fuso }]
              : []),
            ...FUSOS_OFERECIDOS.map((fuso) => ({ value: fuso.codigo, label: t(fuso.rotulo) })),
          ]}
        />
        <Pick
          label={t("Profissional que o agente pode consultar e marcar")}
          value={profissional}
          onChange={(event) => setProfissional(event.target.value)}
          placeholder={t("Selecione a unidade e teste a conexão")}
          required={agendar}
          options={[
            ...(profissional && profissionais.length === 0
              ? [
                  {
                    value: profissional,
                    label: `${t("Profissional configurado")} · ID ${profissional}`,
                  },
                ]
              : []),
            ...profissionais.map(({ id, nome }) => ({ value: String(id), label: nome })),
          ]}
        />
        <p className="text-sm text-muted-foreground lg:col-span-2">
          {t("Com um profissional escolhido, os horários livres, os dias com vaga e as listas de profissionais que a IA consulta ficam restritos a ele. Sem escolha, ela consulta todos. A equipe continua vendo todos.")}
        </p>
      </div>
      <label className="flex items-start gap-3 rounded-md border p-4 text-sm">
        <input
          className="mt-1 size-4 accent-primary"
          type="checkbox"
          name="agenda_principal"
          disabled={!agenda || Boolean(token.trim())}
          defaultChecked={agenda?.agenda_principal}
        />
        <span>
          <span className="block font-medium">{t("Usar Feegow como agenda principal")}</span>
          <span className="mt-1 block text-muted-foreground">
            {t(
              "Salve o token primeiro. Novos horários e consultas serão tratados no Feegow. Os compromissos existentes continuam na agenda de origem.",
            )}
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-primary"
          disabled
          aria-labelledby="lembretes-feegow-rotulo"
          aria-describedby="lembretes-feegow-aviso"
        />
        <span>
          <span id="lembretes-feegow-rotulo">{t("Enviar lembretes para consultas Feegow")}</span>
          <span id="lembretes-feegow-aviso" className="mt-1 block text-muted-foreground">
            {t(
              "Envio indisponível no CRM. Para enviar lembretes, é preciso sincronizar a consulta e vincular o paciente, o destinatário e o tipo de atendimento.",
            )}
          </span>
        </span>
      </label>
      {mensagem && (
        <p
          role={erro ? "alert" : "status"}
          className={
            erro
              ? "rounded-md border border-destructive/40 p-3 text-sm text-destructive"
              : "text-sm"
          }
        >
          {mensagem}
        </p>
      )}
      <Button
        className="w-fit"
        disabled={aguardando || testando || !unidade || (agendar && !profissional)}
        type="submit"
      >
        {aguardando ? t("Salvando…") : t("Salvar configuração")}
      </Button>
    </form>
  );
}
