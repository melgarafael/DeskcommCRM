"use client";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { CheckCircle, CircleNotch, Phone, Warning } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import type { AceiteDoRiscoNoQrNaTela } from "@/lib/instalacao/aceite-do-risco-no-qr";
import {
  ehMotivoDoFimDoPareamento,
  type MotivoDoFimDoPareamento,
} from "@/lib/wacalls/motivo-do-pareamento";

/**
 * Parear a chamada de voz WhatsApp (WaCalls) — spec §5.1/§4.2 de
 * docs/specs/18-spec-voice-calls-wacalls.md.
 *
 * ─── Por que o QR chega por SSE e não por polling de imagem ─────────────────
 * O canal por QR (`ConnectionsClient`) recarrega uma tag `<img>` a cada 15s
 * porque o transporte de mensagens serve o QR do momento em uma rota própria. O WaCalls não tem
 * essa rota: ele EMPURRA o QR pela stream de eventos, uma vez, quando muda.
 * Por isso esta tela abre um `EventSource` só durante o pareamento — nunca em
 * repouso — e fecha assim que "pareado" chega ou o operador sai da tela.
 *
 * ─── Segundo dispositivo, risco aceito ───────────────────────────────────────
 * Este QR pareia um SEGUNDO aparelho vinculado ao MESMO WhatsApp Business já
 * conectado (decisão de produto §1.2 da spec — risco de banimento aceito,
 * opt-in por org). O aviso fica na tela porque quem escaneia precisa saber
 * disso antes de decidir.
 */
interface Estado {
  configured: boolean;
  paired: boolean;
  status: string | null;
  jid: string | null;
  /** `channel_sessions.status_reason` — o motivo do último desfecho, quando houve. */
  motivo?: string | null;
}

function errMsg(err: unknown, fallback: string, t: (texto: string) => string): string {
  return err instanceof ApiError && err.message ? t(err.message) : t(fallback);
}

/**
 * O TEXTO DO MOTIVO — e o que ele NÃO pode dizer.
 *
 * Para `client_outdated` e `sem_codigo` a frase não manda parear de novo: a
 * recusa de versão não se resolve tentando outra vez, e um pareamento que
 * morreu antes de gerar código precisa que alguém olhe o serviço de voz. Quem
 * manda tentar de novo é só o código vencido — ali o caminho é esse mesmo.
 */
function textoDoMotivo(motivo: MotivoDoFimDoPareamento, t: (texto: string) => string): string {
  switch (motivo) {
    case "client_outdated":
      return t(
        "O WhatsApp recusou a versão do cliente que o serviço de voz usa (client outdated). Parear de novo pelo mesmo serviço não resolve: atualize o serviço de voz desta instalação e tente outra vez.",
      );
    case "erro_do_pareamento":
      return t(
        "O serviço de voz reportou um erro durante o pareamento. O detalhe está no log do serviço de voz.",
      );
    case "codigo_venceu":
      return t("O código de pareamento venceu antes de ser lido. Gere outro.");
    case "sem_codigo":
      return t(
        "O serviço de voz encerrou o pareamento antes de gerar o código, e não informou o motivo. Se a causa for a versão do cliente do WhatsApp, o log do serviço de voz mostra «Client outdated (405)».",
      );
  }
}

export function CanalVozClient({
  wacallsConfigured,
  aceiteDoRiscoNoQr,
}: {
  wacallsConfigured: boolean;
  aceiteDoRiscoNoQr?: AceiteDoRiscoNoQrNaTela;
}) {
  const t = useT();
  const aceiteId = useId();
  const [estado, setEstado] = useState<Estado | null>(null);
  // A escolha da ORGANIZAÇÃO, que é outra pergunta que `paired`. Ler aqui é o
  // que evita o pior desfecho: a tela oferecer "Conectar", a pessoa escanear o
  // QR com o celular na mão, e só então descobrir que faltava ligar noutra
  // tela. Fazer alguém agir para descobrir que não podia é pior que dizer antes.
  const [vozLigada, setVozLigada] = useState<boolean | null>(null);
  const [pareando, setPareando] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  // O motivo do pareamento que não subiu — o que substitui o spinner eterno.
  // Chega pela stream (`failed`) ou vem gravado no `status` de quem abre a tela
  // depois; nos dois caminhos a tela diz POR QUE, em vez de só "Não pareado".
  const [falha, setFalha] = useState<MotivoDoFimDoPareamento | null>(null);
  // Aceite do risco (#6386): com a opção ligada, o pareamento de voz só dispara
  // depois do POST em `voice/sessions/qr-risk-acceptance` gravar o aceite no
  // servidor para o hash do texto exibido. Desmarcar volta a bloquear. Com a
  // opção desligada ou a prop ausente, nada disto aparece.
  const exigirAceite = aceiteDoRiscoNoQr?.exigir === true;
  const [marcado, setMarcado] = useState(false);
  const [aceiteGravado, setAceiteGravado] = useState(false);
  const [aceitando, setAceitando] = useState(false);
  const [aceiteErro, setAceiteErro] = useState<string | null>(null);
  const liberadoParaParear = !exigirAceite || (marcado && aceiteGravado);
  const esRef = useRef<EventSource | null>(null);

  const aceitarRisco = async () => {
    if (!aceiteDoRiscoNoQr || !marcado || aceitando) return;
    setAceitando(true);
    setAceiteErro(null);
    try {
      await apiClient.post(
        "/api/v1/voice/sessions/qr-risk-acceptance",
        { texto_hash: aceiteDoRiscoNoQr.textoHash },
        { timeoutMs: 15_000 },
      );
      setAceiteGravado(true);
    } catch (err) {
      setAceiteGravado(false);
      setAceiteErro(
        err instanceof ApiError && err.message
          ? err.message
          : t("Não foi possível registrar o aceite. Tente novamente."),
      );
    } finally {
      setAceitando(false);
    }
  };

  const carregar = async () => {
    try {
      const r = await apiClient.get<{ data: Estado }>("/api/v1/voice/sessions/status");
      setEstado(r.data);
      setFalha(ehMotivoDoFimDoPareamento(r.data.motivo) && !r.data.paired ? r.data.motivo : null);
    } catch {
      setEstado(null);
    }
    try {
      const o = await apiClient.get<{ data: { ligada: boolean } }>("/api/v1/voice/opt-in");
      setVozLigada(o.data.ligada);
    } catch {
      // `null` = não deu para saber. O aviso abaixo só aparece com `false`
      // EXPLÍCITO: esconder o botão porque uma leitura falhou tiraria o caminho
      // de quem está com tudo certo. Falha ABERTA na informação; quem fecha a
      // ação é a rota, que checa de novo no servidor.
      setVozLigada(null);
    }
  };

  useEffect(() => {
    void carregar();
    return () => esRef.current?.close();
  }, []);

  const parear = async () => {
    // A trava da tela espelha a do servidor: o pareamento não começa antes do
    // aceite gravado quando a instalação exige.
    if (!liberadoParaParear) return;
    setPareando(true);
    setQrDataUrl(null);
    setFalha(null);
    try {
      // A stream tem que estar ABERTA antes de disparar o pareamento: o
      // WaCalls emite o QR no INSTANTE em que a sessão é criada (whatsmeow
      // gera na hora), não em resposta a quem está ouvindo. O relay não exige
      // sessão para abrir — ele reconhece a nossa pelo nome quando ela nasce
      // (`lib/wacalls/nome-da-sessao.ts`), então não há mais passo de
      // "preparar" antes: o POST único cria a sessão e o QR chega por aqui.
      let pareamentoDisparado = false;
      const es = new EventSource("/api/v1/voice/events");
      esRef.current = es;
      es.onopen = () => {
        if (pareamentoDisparado) return;
        pareamentoDisparado = true;
        apiClient.post("/api/v1/voice/sessions/pair", {}).catch((err) => {
          es.close();
          esRef.current = null;
          setPareando(false);
          // O QR que talvez já tenha chegado é de uma sessão que a rota desfez.
          setQrDataUrl(null);
          toast.error(errMsg(err, "Não foi possível iniciar o pareamento.", t));
          // Recarrega SEMPRE: o 409 `voice_already_paired` é justamente o caso
          // em que a rota acabou de corrigir o banco (o WaCalls já estava
          // pareado), e sem reler a tela seguia "Não pareado" com o botão.
          void carregar();
        });
      };
      es.onmessage = (ev) => {
        const payload = JSON.parse(ev.data) as {
          type: string;
          dataUrl?: string;
          motivo?: string;
        };
        if (payload.type === "qr" && payload.dataUrl) {
          setQrDataUrl(payload.dataUrl);
        } else if (payload.type === "failed") {
          // O pareamento terminou SEM subir. Aqui ficava o silêncio que a
          // #4937 existe para matar: sem QR, a stream seguia aberta e a tela
          // girava "Preparando o código…" para sempre.
          es.close();
          esRef.current = null;
          setPareando(false);
          setQrDataUrl(null);
          setFalha(ehMotivoDoFimDoPareamento(payload.motivo) ? payload.motivo : "sem_codigo");
        } else if (payload.type === "expired") {
          es.close();
          esRef.current = null;
          setPareando(false);
          setQrDataUrl(null);
          toast.error(t("O código de pareamento venceu. Clique em parear para gerar outro."));
        } else if (payload.type === "paired") {
          es.close();
          esRef.current = null;
          setPareando(false);
          setQrDataUrl(null);
          toast.success(t("Chamada de voz pareada!"));
          void carregar();
        }
      };
      es.onerror = () => {
        es.close();
        esRef.current = null;
        setPareando(false);
        // Sem a stream não chega "venceu" nem "pareado": um QR que ficasse na
        // tela seria um código morto, e o botão de tentar de novo não voltaria.
        setQrDataUrl(null);
        toast.error(t("Não foi possível receber o código de pareamento. Tente novamente."));
        // A pessoa pode ter escaneado antes de a conexão cair.
        void carregar();
      };
    } catch (err) {
      toast.error(errMsg(err, "Não foi possível iniciar o pareamento.", t));
      setPareando(false);
    }
  };

  if (!wacallsConfigured) {
    return (
      <div className="rounded-md border border-warning bg-warning-bg p-4 text-sm text-warning-fg">
        <p className="font-medium">{t("A chamada de voz não está configurada.")}</p>
        <p className="mt-1">
          {t("Falta o endereço do serviço (")}
          <code>WACALLS_API_BASE_URL</code>
          {t(") nas variáveis de ambiente desta instalação.")}
        </p>
      </div>
    );
  }

  if (vozLigada === false) {
    return (
      <div className="rounded-md border border-border bg-surface p-4 text-sm">
        <p className="font-medium">{t("A chamada de voz está desligada nesta empresa.")}</p>
        <p className="mt-1 text-muted-foreground">
          {t(
            "Conectar o aparelho exige ligá-la antes, em Configurações › Segurança — é lá que está o aviso sobre o risco de o WhatsApp bloquear a conta, e quem liga precisa ter lido.",
          )}
        </p>
      </div>
    );
  }

  const conectado = estado?.paired ?? false;

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t("Chamada de voz por WhatsApp")}</h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "Um segundo aparelho vinculado ao mesmo número já conectado, só para ligar e atender chamadas. Escaneie uma vez para ativar.",
            )}
          </p>
        </div>
        {conectado ? (
          <Badge variant="secondary">{t("Conectado")}</Badge>
        ) : (
          <Badge variant="outline">{t("Não pareado")}</Badge>
        )}
      </div>

      {conectado && (
        <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
          <p className="font-medium">{estado?.jid ?? t("Aparelho pareado")}</p>
        </div>
      )}

      {falha && !conectado && (
        <div
          role="status"
          className="rounded-md border border-warning bg-warning-bg p-3 text-sm text-warning-fg"
        >
          <p className="flex items-center gap-1.5 font-medium">
            <Warning size={16} weight="fill" aria-hidden />
            {t("O pareamento da chamada de voz não subiu.")}
          </p>
          <p className="mt-1">{textoDoMotivo(falha, t)}</p>
        </div>
      )}

      {qrDataUrl ? (
        <div className="flex flex-col items-center gap-3 py-2">
          <p className="text-xs text-muted-foreground">
            {t(
              "No celular: WhatsApp → Aparelhos conectados → Conectar um aparelho → escaneie o código.",
            )}
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrDataUrl}
            alt={t("QR Code para parear chamada de voz")}
            className="h-64 w-64 rounded-md border bg-white p-2"
          />
        </div>
      ) : pareando ? (
        <div className="flex flex-col items-center gap-2 py-6 text-sm text-muted-foreground">
          <CircleNotch size={28} className="animate-spin" aria-hidden />
          {t("Preparando o código…")}
        </div>
      ) : !conectado ? (
        <div className="space-y-3">
          {exigirAceite && (
            <div className="space-y-3 rounded-md border border-warning/40 bg-muted/40 p-4">
              <p className="text-sm font-medium">{t("Aviso de risco da conexão por QR Code")}</p>
              <p className="text-sm text-muted-foreground">{aceiteDoRiscoNoQr?.texto}</p>
              <label htmlFor={aceiteId} className="flex items-start gap-2 text-sm">
                <input
                  id={aceiteId}
                  type="checkbox"
                  checked={marcado}
                  disabled={aceitando}
                  onChange={(event) => {
                    const valor = event.target.checked;
                    setMarcado(valor);
                    setAceiteErro(null);
                    if (!valor) setAceiteGravado(false);
                  }}
                  className="mt-0.5 h-4 w-4"
                />
                <span>{t("Li e aceito o aviso de risco acima")}</span>
              </label>
              {!aceiteGravado && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!marcado || aceitando}
                    onClick={() => void aceitarRisco()}
                  >
                    {aceitando ? t("Registrando aceite…") : t("Aceitar e continuar")}
                  </Button>
                </div>
              )}
              {aceiteErro && (
                <p role="alert" className="text-sm text-error-fg">
                  {aceiteErro}
                </p>
              )}
            </div>
          )}
          <div>
            <Button size="sm" onClick={parear} disabled={pareando || !liberadoParaParear}>
              <Phone size={14} aria-hidden />
              {t("Parear chamada de voz")}
            </Button>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t(
                "Risco aceito: um segundo aparelho vinculado ao mesmo número pode ser sinalizado pelo WhatsApp.",
              )}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm font-medium text-success-fg">
          <CheckCircle size={18} weight="fill" aria-hidden />
          {t("Pronto para ligar — o botão de chamar aparece nos contatos com telefone.")}
        </div>
      )}
    </Card>
  );
}
