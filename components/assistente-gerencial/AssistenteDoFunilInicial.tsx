"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { apiClient } from "@/lib/api/client";
import type { PropostaDeFunil } from "@/lib/onboarding/proposta-de-funil";
import type { ComponentProps } from "react";
import type { ConexaoDoFunil } from "@/lib/assistente-gerencial/conexao-do-funil";
import { ConectarIA } from "./ConectarIA";
import { QuadroClient } from "@/app/onboarding/funil/_client";

export function QuadroComAssistente({
  organizacaoDaAba,
  usuarioDaAba,
  conexao,
  ...editor
}: Pick<ComponentProps<typeof QuadroClient>, "atual" | "sugestao"> & {
  conexao?: ConexaoDoFunil;
  organizacaoDaAba: string;
  usuarioDaAba: string;
}) {
  const montado = useDepoisDeMontar();
  const [consultando, setConsultando] = useState(false);
  return (
    <QuadroClient
      {...editor}
      organizacaoDaAba={organizacaoDaAba}
      usuarioDaAba={usuarioDaAba}
      ocupado={!montado || consultando}
      renderAssistente={(quadro, aoPropor) => (
        <AssistenteDoFunil
          organizacaoDaAba={organizacaoDaAba}
          usuarioDaAba={usuarioDaAba}
          inicial={conexao}
          quadro={quadro}
          disabled={consultando}
          aoConsultar={setConsultando}
          aoPropor={aoPropor}
        />
      )}
    />
  );
}

export function AssistenteDoFunil({
  organizacaoDaAba,
  inicial,
  quadro,
  usuarioDaAba,
  disabled,
  aoConsultar,
  aoPropor,
}: {
  organizacaoDaAba: string;
  inicial?: ConexaoDoFunil;
  quadro: PropostaDeFunil;
  usuarioDaAba: string;
  disabled: boolean;
  aoConsultar: (ocupado: boolean) => void;
  aoPropor: (proposta: PropostaDeFunil) => void;
}) {
  const t = useT();
  const descricao = t("Descreva como um cliente passa do primeiro contato até fechar negócio.");
  const [texto, setTexto] = useState("");
  const [historico, setHistorico] = useState<
    Array<{ role: "user" | "assistant"; content: string }>
  >([]);
  const [erro, setErro] = useState("");
  const [conexao, setConexao] = useState<ConexaoDoFunil>(inicial ?? { estado: "pronta" });
  const emCurso = useRef(false);
  async function consultar() {
    if (!texto.trim() || disabled || emCurso.current) return;
    emCurso.current = true;
    aoConsultar(true);
    setErro("");
    const mensagens = [...historico, { role: "user" as const, content: texto.trim() }].slice(-11);
    try {
      const { data } = await apiClient.post<{
        data: { pergunta: string } | { quadro: PropostaDeFunil };
      }>(
        "/api/v1/assistente-gerencial/funil",
        {
          organizacao_da_aba: organizacaoDaAba,
          usuario_da_aba: usuarioDaAba,
          mensagens,
          quadro,
        },
        { timeoutMs: 120_000 },
      );
      if ("pergunta" in data) {
        setHistorico([...mensagens, { role: "assistant", content: data.pergunta }]);
      } else {
        aoPropor(data.quadro);
        setHistorico([]);
      }
      setTexto("");
    } catch (e) {
      if (
        e instanceof ApiError &&
        [
          "ai_not_configured",
          "ai_provider_denied",
          "ai_invalid_model",
          "ai_model_unavailable",
        ].includes(e.code)
      ) {
        setConexao({ estado: "indisponivel" });
      }
      setErro(e instanceof ApiError && !e.semEnvelope ? e.message : t("A consulta falhou."));
    } finally {
      emCurso.current = false;
      aoConsultar(false);
    }
  }
  if (conexao.estado !== "pronta")
    return (
      <ConectarIA
        org={organizacaoDaAba}
        usuario={usuarioDaAba}
        inicial={conexao}
        falha={erro}
        aoConectar={() => {
          setErro("");
          setConexao({ estado: "pronta" });
        }}
      />
    );
  return (
    <section className="space-y-3" aria-labelledby="configurar-funil-ia">
      <h3 id="configurar-funil-ia" className="font-semibold">
        {t("Como você quer organizar seus clientes?")}
      </h3>
      {historico.at(-1)?.role === "assistant" && (
        <p role="status" className="break-words">
          {historico.at(-1)?.content}
        </p>
      )}
      <form
        className="flex flex-col items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void consultar();
        }}
      >
        <textarea
          aria-label={descricao}
          placeholder={descricao}
          rows={3}
          maxLength={1500}
          className="w-full resize-y rounded-md border border-border bg-background p-3 text-base sm:text-sm"
          disabled={disabled}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <Button type="submit" disabled={disabled || !texto.trim()}>
          {disabled ? t("Processando") : t("Enviar mensagem")}
        </Button>
      </form>
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </section>
  );
}
