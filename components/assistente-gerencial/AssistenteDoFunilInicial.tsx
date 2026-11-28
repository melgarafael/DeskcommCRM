"use client";
import { useRef, useState } from "react";
import {
  AssistenteComposer,
  useEscolhaDoAssistente,
} from "@/components/assistente-gerencial/AssistenteComposer";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { PropostaDeFunil } from "@/lib/onboarding/proposta-de-funil";
import type { ComponentProps } from "react";
import { QuadroClient } from "@/app/onboarding/funil/_client";

export function QuadroComAssistente({
  organizacaoDaAba,
  podeUsarAssistente,
  ...editor
}: Pick<ComponentProps<typeof QuadroClient>, "atual" | "sugestao"> & {
  organizacaoDaAba: string;
  podeUsarAssistente: boolean;
}) {
  const [consultando, setConsultando] = useState(false);
  return (
    <QuadroClient
      {...editor}
      organizacaoDaAba={organizacaoDaAba}
      ocupado={consultando}
      renderAssistente={
        podeUsarAssistente
          ? (quadro, aoPropor) => (
              <AssistenteDoFunil
                organizacaoDaAba={organizacaoDaAba}
                quadro={quadro}
                disabled={consultando}
                aoConsultar={setConsultando}
                aoPropor={aoPropor}
              />
            )
          : undefined
      }
    />
  );
}

export function AssistenteDoFunil({
  organizacaoDaAba,
  quadro,
  disabled,
  aoConsultar,
  aoPropor,
}: {
  organizacaoDaAba: string;
  quadro: PropostaDeFunil;
  disabled: boolean;
  aoConsultar: (ocupado: boolean) => void;
  aoPropor: (proposta: PropostaDeFunil) => void;
}) {
  const t = useT();
  const escolha = useEscolhaDoAssistente();
  const [texto, setTexto] = useState("");
  const [historico, setHistorico] = useState<
    Array<{ role: "user" | "assistant"; content: string }>
  >([]);
  const [erro, setErro] = useState("");
  const emCurso = useRef(false);
  async function consultar() {
    if (!texto.trim() || !escolha.escolha || disabled || emCurso.current) return;
    emCurso.current = true;
    aoConsultar(true);
    setErro("");
    const mensagens = [...historico, { role: "user" as const, content: texto.trim() }].slice(-11);
    try {
      const { data } = await apiClient.post<{
        data: { pergunta: string } | { quadro: PropostaDeFunil };
      }>(
        "/api/v1/assistente-gerencial/conversa",
        {
          escolha: escolha.escolha,
          mensagens,
          configuracao_funil: { organizacao_da_aba: organizacaoDaAba, quadro },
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
      setErro(e instanceof Error ? e.message : t("A consulta falhou."));
    } finally {
      emCurso.current = false;
      aoConsultar(false);
    }
  }
  return (
    <section className="space-y-3" aria-labelledby="configurar-funil-ia">
      <h3 id="configurar-funil-ia" className="font-semibold">
        {t("Como você quer organizar seus clientes?")}
      </h3>
      {historico.at(-1)?.role === "assistant" && <p role="status">{historico.at(-1)?.content}</p>}
      <AssistenteComposer
        id="pedido-do-funil"
        value={texto}
        onChange={setTexto}
        escolha={escolha}
        placeholder={t("Descreva como um cliente passa do primeiro contato até fechar negócio.")}
        disabled={disabled}
        onEnter={() => void consultar()}
        onSubmit={(e) => {
          e.preventDefault();
          void consultar();
        }}
      />
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </section>
  );
}
