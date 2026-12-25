"use client";

import { useState } from "react";
import { prepararConexaoDoFunil } from "@/app/actions/onboarding/conexaoDoFunil";
import { AddCredentialDialog } from "@/app/app/ai/credentials/_components/AddCredentialDialog";
import { PainelDeLoginCodex } from "@/app/app/ai/credentials/_components/PainelDeLoginCodex";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ConexaoDoFunil } from "@/lib/assistente-gerencial/conexao-do-funil";
import { chamadasDoAssistente } from "@/lib/assistente-gerencial/pontos";

export function ConectarIA({
  org,
  usuario,
  inicial,
  falha,
  aoConectar,
}: {
  org: string;
  usuario: string;
  inicial: ConexaoDoFunil;
  falha: string;
  aoConectar: () => void;
}) {
  const t = useT();
  const [estado, setEstado] = useState(inicial);
  const [login, setLogin] = useState<{ url: string; codeVerifier: string } | null>(null);
  const [dialogo, setDialogo] = useState(false);
  const [manual, setManual] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState(falha);
  const config = estado.estado === "configurar" ? estado : null;
  async function conferir(acao: "conferir" | "login" | "revisar", id?: string) {
    if (ocupado) return;
    setOcupado(true);
    setErro("");
    try {
      const opcao = config?.opcoes.find((o) => o.id === id);
      if (opcao) {
        await apiClient.put("/api/v1/ai/providers", {
          purpose: chamadasDoAssistente.conversa.purpose,
          provider: opcao.provider,
          credential_id: opcao.id,
          model_id: opcao.modelo,
          is_enabled: true,
        });
      }
      for (let n = 0; n < 5; n++) {
        const r = await prepararConexaoDoFunil({ org, usuario, acao });
        if (!r) {
          setErro(t("Não foi possível conferir a conexão. Reabra o primeiro acesso."));
          return;
        }
        if (r.estado === "login") {
          setLogin(r);
          return;
        }
        if (r.estado === "pronta") {
          aoConectar();
          return;
        }
        setEstado(r);
        if (r.estado !== "configurar" || !r.pendente || n === 4) break;
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      if (opcao)
        setErro(t("Não consegui confirmar a escolha em IA › Provedores. Confira a conexão."));
    } catch {
      setErro(t("Não consegui confirmar a escolha em IA › Provedores. Confira a conexão."));
    } finally {
      setOcupado(false);
    }
  }

  if (manual)
    return (
      <Button type="button" variant="outline" onClick={() => setManual(false)}>
        {t("Configurar a IA")}
      </Button>
    );
  return (
    <section
      className="min-w-0 space-y-3 rounded-lg border bg-surface p-4 text-sm"
      aria-labelledby="conectar-ia"
    >
      <h3 className="font-semibold" id="conectar-ia">
        {t("Quer ajuda da IA para montar o quadro?")}
      </h3>
      {config ? (
        <>
          <p>
            {t(
              "Conecte a IA da sua empresa ou ajuste as colunas abaixo. Seu rascunho fica nesta tela.",
            )}
          </p>
          {config.pendente && (
            <p role="status">
              {t("A chave está em validação. Confira a conexão em alguns instantes.")}
            </p>
          )}
          {config.recusada && (
            <p role="alert">
              {t("Uma credencial não foi validada. Confira os dados ou conecte outra conta.")}
            </p>
          )}
          {config.semModelo && (
            <p role="status">
              {t(
                "Há uma credencial sem modelo compatível. Confira IA › Provedores depois do primeiro acesso.",
              )}
            </p>
          )}
          {config.opcoes.length > 0 && (
            <p>
              {t(
                "Ao confirmar, esta escolha fica em IA › Provedores para a conversa do assistente da empresa.",
              )}
            </p>
          )}
          {config.opcoes.map((o) => (
            <div key={o.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-all">
                {o.nome} · {o.modelo}
              </span>
              <Button
                type="button"
                disabled={ocupado}
                onClick={() => void conferir("conferir", o.id)}
              >
                {t("Usar no assistente")}
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {config.assinatura && !login && (
              <Button type="button" disabled={ocupado} onClick={() => void conferir("login")}>
                {t("Conectar ChatGPT")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={ocupado}
              onClick={() => setDialogo(true)}
            >
              {t("Usar chave de API")}
            </Button>
          </div>
          {dialogo && (
            <AddCredentialDialog
              open
              onOpenChange={setDialogo}
              abaDoFunil={{ organizacao_da_aba: org, usuario_da_aba: usuario }}
              aoSalvar={() => void conferir("conferir")}
            />
          )}
          {login && (
            <PainelDeLoginCodex
              url={login.url}
              codeVerifier={login.codeVerifier}
              conectado={false}
              validada={false}
              siwcAutorizado={false}
              aoConectar={() => {
                setLogin(null);
                void conferir("conferir");
              }}
            />
          )}
        </>
      ) : (
        !erro && (
          <p role="status">
            {t("Não consegui conferir a IA da empresa. Você pode continuar manualmente.")}
          </p>
        )
      )}
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={ocupado}
          onClick={() => void conferir(falha ? "revisar" : "conferir")}
        >
          {ocupado ? t("Processando") : t("Conferir conexão")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setLogin(null);
            setManual(true);
            document.getElementById("nome_do_quadro")?.focus();
          }}
        >
          {t("Continuar manualmente")}
        </Button>
      </div>
    </section>
  );
}
