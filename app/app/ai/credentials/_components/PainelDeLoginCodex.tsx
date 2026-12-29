"use client";

import { useState, useTransition } from "react";

import {
  conectarLoginCodex,
  desconectarLoginCodexAgora,
} from "@/app/actions/settings/conectarLoginCodex";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

import { AssinaturaNaoOuveAudio } from "./AssinaturaNaoOuveAudio";

/**
 * O PAINEL SIWC — o link, o campo de colagem, o aviso e o estado
 * da conta DESTE empresa.
 *
 * ─── Por que ele mora em Credenciais e não mais em /admin/sistema ──────────
 *
 * A decisão do mantenedor (PR #1672) foi "uma conta ChatGPT por empresa": o
 * interruptor continua sendo o da instalação, em `/admin/sistema`, mas quem
 * CONECTA é o admin da empresa, no mesmo lugar onde ela já guarda as outras
 * credenciais de IA. Quem revende escolhe se conecta a conta dele em cada
 * empresa ou deixa o cliente conectar a dele — e o caminho do revendedor é o
 * modo suporte `full`, que já resolve como admin da empresa.
 *
 * ─── O aviso é longo de propósito ──────────────────────────────────────────
 *
 * As três frases são as que alguém só descobre depois de quebrar: o
 * SIWC usa o fluxo público documentado pela OpenAI para apps auto-hospedados;
 * o recurso nasce DESLIGADO (o interruptor é da instalação), e eventual
 * reserva continua sendo a chave de API da própria organização.
 */
export function PainelDeLoginCodex({
  url,
  codeVerifier,
  conectado,
  validada,
  siwcAutorizado,
  aoConectar,
}: {
  url: string;
  codeVerifier: string;
  /** Há linha de login nesta empresa? Vem do servidor, já filtrado por módulo. */
  conectado: boolean;
  /** `validated_at` preenchido — a troca (ou a renovação) provou o login. */
  validada: boolean;
  /** A credencial salva autoriza os scopes SIWC para usar a assinatura. */
  siwcAutorizado: boolean;
  aoConectar?: () => void;
}) {
  const t = useT();
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [conectouAgora, setConectouAgora] = useState(false);
  const [pendente, startTransition] = useTransition();

  /** As falhas que as actions devolvem — na voz de quem opera a VPS. */
  const NOSSAS_MENSAGENS: Record<string, string> = {
    invalid_input:
      "O código colado não tem cara de código. Cole o endereço inteiro que o navegador mostrou.",
    troca_recusada:
      "A OpenAI recusou o código. Ele é de uso único: gere o link de novo e cole o código novo.",
    plano_nao_autorizado:
      "Esta conta não concedeu os escopos necessários para usar modelos pela assinatura. Gere um link novo, autorize o acesso e conecte novamente.",
    identidade_invalida:
      "Não foi possível validar a identidade devolvida pela OpenAI. Gere um link novo e tente conectar outra vez.",
    conta_diferente:
      "Esta empresa já está vinculada a outra conta ChatGPT. Desconecte a conta atual antes de vincular uma conta diferente.",
    registro_incompleto:
      "A OpenAI não concluiu o cadastro desta instalação. Recarregue a tela e tente de novo.",
    host_siwc:
      "Não foi possível registrar o identificador desta instalação. Tente de novo e, se persistir, peça ao administrador da instalação para verificar o banco.",
    cifragem:
      "Este servidor não tem a chave de cifra (AI_CRED_AES_KEY) configurada, então o login não pode ser guardado.",
    banco: "O banco recusou a gravação. Tente de novo em instantes.",
    modulo_desligado:
      "O recurso está desligado nesta instalação. Só quem administra a instalação pode ligá-lo, em Recursos opcionais.",
    forbidden_role: "Somente o administrador desta empresa pode conectar a conta.",
    forbidden_tenant: "Você não tem uma empresa ativa para gravar esta conta.",
    unauthenticated: "Sessão expirada. Entre de novo.",
    somente_leitura: "Acompanhamento somente leitura ou encerrado.",
    retorno_sem_estado:
      "Cole o endereço inteiro da barra do navegador (começa com http://127.0.0.1:1455/auth/callback), não só o código.",
    estado_invalido:
      "Este endereço não veio do link desta tela, aberto por você nesta empresa — ou o link venceu (vale 10 minutos e uma vez só). Recarregue a página, abra o link de novo e cole o endereço novo.",
  };

  function conectar() {
    setErro(null);
    const limpo = codigo.trim();
    startTransition(async () => {
      const r = await conectarLoginCodex({ codigo: limpo, codeVerifier });
      if (r.ok) {
        setConectouAgora(true);
        setCodigo("");
        aoConectar?.();
        return;
      }
      if (r.error === "mfa_required") return irAoDesafioDeMfa();
      setErro(
        t(
          ehRecusaDeEscrita(r.error)
            ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
            : (NOSSAS_MENSAGENS[r.error] ?? "Não deu para conectar. Tente de novo em instantes."),
        ),
      );
    });
  }

  function desconectar() {
    setErro(null);
    startTransition(async () => {
      const r = await desconectarLoginCodexAgora();
      if (r.ok) {
        setConectouAgora(false);
        return;
      }
      if (r.error === "mfa_required") return irAoDesafioDeMfa();
      setErro(t(NOSSAS_MENSAGENS[r.error] ?? "Não deu para desconectar. Tente de novo em instantes."));
    });
  }

  const jaConectado = (conectado && !conectouAgora) || conectouAgora;

  /**
   * O nome que a tela de consentimento da OpenAI vai trazer preenchido no campo
   * "Nome" (#5343). Lido do próprio link: só a primeira conexão, sem client_id,
   * leva a sugestão, e quem instala com marca própria precisa saber que pode
   * trocá-la antes de continuar.
   */
  const nomeSugerido = URL.canParse(url) ? new URL(url).searchParams.get("agent_name_hint") : null;

  return (
    <Card data-testid="painel-login-codex">
      <CardHeader>
        <CardTitle>{t("Conectar a assinatura do ChatGPT")}</CardTitle>
        <CardDescription>
          {t(
            "Cada empresa conecta a própria conta do ChatGPT. Abra o link e entre com a conta que tem a assinatura. No fim, o navegador vai para http://127.0.0.1:1455/auth/callback, que pode não abrir — é esperado. Copie esse endereço inteiro, da barra do navegador, e cole aqui.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <AssinaturaNaoOuveAudio />
        <div className="space-y-1">
          <Label htmlFor="codex-link" className="text-base">
            {t("Link de acesso")}
          </Label>
          {aoConectar && (
            <a href={url} target="_blank" rel="noreferrer" className="block text-sm underline">
              {t("Abrir o ChatGPT em outra aba")}
            </a>
          )}
          <Input id="codex-link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          {nomeSugerido && (
            <p className="text-sm text-muted-foreground" data-testid="aviso-nome-sugerido-codex">
              {t(
                "A OpenAI pode sugerir “{nome}” no campo “Nome”. Se quiser outro nome, troque no próprio campo antes de continuar.",
              ).replace("{nome}", nomeSugerido)}
            </p>
          )}
        </div>

        <InputAction
          label={t("Endereço em que o navegador parou")}
          labelClassName="text-base"
          action={
            <Button onClick={conectar} disabled={pendente || codigo.trim() === ""}>
              {t("Conectar")}
            </Button>
          }
        >
          <Input
            id="codex-codigo"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            disabled={pendente}
            autoComplete="off"
            spellCheck={false}
          />
        </InputAction>

        <div
          className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm"
          data-testid="aviso-login-codex"
        >
          <p className="font-medium">{t("Antes de ligar")}</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {t(
                "A autorização usa Sign in with ChatGPT para apps auto-hospedados. O acesso depende dos termos e limites de uso da assinatura e pode mudar conforme as regras da OpenAI.",
              )}
            </li>
            <li>
              {t(
                "Este recurso vem desligado por padrão; só quem administra a instalação pode ligá-lo, em Recursos opcionais. Ligado, cada empresa conecta a própria conta aqui.",
              )}
            </li>
            <li>
              {t(
                "A assinatura é pessoal e tem limites por janela de uso. Não compartilhe esta conta entre organizações nem tente contornar os limites.",
              )}
            </li>
            <li>
              {t(
                "Para atendimento de clientes em volume, prefira uma chave de API da própria organização. Se configurada, ela pode servir como reserva quando a assinatura atingir limites ou falhar.",
              )}
            </li>
          </ul>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border p-4 text-sm">
          <p data-testid="estado-login-codex">
            {jaConectado && !siwcAutorizado && !conectouAgora
              ? t("Há um login anterior salvo, mas ele ainda não autorizou o uso do plano ChatGPT. Conecte novamente por este link para listar modelos e usar a assinatura.")
              : jaConectado
              ? t(
                  "Conta conectada nesta empresa, guardada com cifra. O sistema renova o token antes de vencer — na janela de 8 dias, e também na hora em que o sistema acordar.",
                )
              : t("Nenhuma conta conectada nesta empresa ainda.")}
            {jaConectado && !validada && !conectouAgora
              ? ` ${t("Ainda sem validação registrada: gere o link de novo e conecte de novo.")}`
              : ""}
          </p>
          {jaConectado && (
            <Button variant="outline" onClick={desconectar} disabled={pendente}>
              {t("Desconectar")}
            </Button>
          )}
        </div>

        {conectouAgora && (
          <p className="text-sm text-muted-foreground" role="status">
            {t(
              "Login guardado com cifra nesta empresa. O agente pode usar a assinatura dentro dos limites dela; se houver falha elegível e uma reserva configurada, usa a chave de API desta organização.",
            )}
          </p>
        )}
        {erro && (
          <p className="text-sm text-destructive" role="alert">
            {erro}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
