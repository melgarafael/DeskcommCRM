"use client";

import { useT } from "@/hooks/i18n/useT";

import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useNotificationPermission } from "@/hooks/notifications/useNotificationPermission";
import {
  ehMotivoDoAparelho,
  encerrarPushDesteAparelho,
  pushNaoEntrega,
  syncPushSubscription,
  type ResultadoDaInscricao,
} from "@/lib/notifications/push_client";
import {
  NOTIFY_UI_CATEGORIES,
  SO_NO_CELULAR,
  algumPushLigado,
  assinarPrefs,
  getPrefsSnapshot,
  getPrefsSnapshotDoServidor,
  gravarCanal,
  pushEfetivo,
  type NotifyCategory,
  type NotifyChannelPref,
} from "@/lib/notifications/prefs";

const LABELS: Record<NotifyCategory, string> = {
  message: "Nova mensagem",
  lead_assigned: "Lead atribuído a você",
  lead_won: "Lead ganho",
  lead_lost: "Lead perdido",
  mention: "Você foi mencionado",
  call_inbound: "Ligação recebida",
  handoff: "A IA passou uma conversa para a equipe",
  stage_alert: "Negócio entrou numa etapa que avisa",
};

export function NotificationPrefsClient() {
  const t = useT();
  const { permission, request } = useNotificationPermission();
  const prefs = useSyncExternalStore(assinarPrefs, getPrefsSnapshot, getPrefsSnapshotDoServidor);
  const denied = permission === "denied";
  const unsupported = permission === "unsupported";
  // A inscrição que não pegou (issues #3116 e #3164). `null` = nada a dizer.
  const [recusaDoPush, setRecusaDoPush] = useState<ResultadoDaInscricao | null>(null);
  // A linha cujo interruptor produziu a recusa: a frase aparece embaixo dela.
  const [linhaDaRecusa, setLinhaDaRecusa] = useState<NotifyCategory>("message");

  /**
   * A FRASE, POR CAUSA (issue #3164).
   *
   * O `ignorado` cobria caminhos que NÃO se parecem, e um texto só para todos
   * mentiria em pelo menos um: "o servidor recusou" para quem está sem internet,
   * "alguma coisa falhou" para quem precisa saber se o problema é do navegador,
   * do aparelho ou da instalação. Cada causa tem a sua frase — a pessoa só
   * consegue resolver sabendo qual é.
   *
   * `sem_vapid` devolve `null` de propósito (#3157): a página já mostra, acima
   * desta tabela, o cartão "Nesta instalação, os avisos só aparecem com o site
   * aberto", com o porquê e como conseguir as chaves. Uma segunda frase aqui
   * repetiria aquela.
   *
   * `sem_rede` e `indisponivel` não afirmam o que a tela não mediu (#3116): o
   * servidor não disse que recusou, e a inscrição anterior pode continuar de pé.
   * Por isso a frase fala do que NÃO deu para confirmar e manda tentar de novo,
   * em vez de anunciar uma recusa que não houve.
   */
  function textoDaInscricao(r: ResultadoDaInscricao): string | null {
    if (r.situacao === "sem_rede")
      return t(
        "Não consegui falar com o servidor, então não sei se este aparelho ficou inscrito: confira a internet e ligue o Push de novo.",
      );
    if (r.situacao === "indisponivel")
      return t(
        "O servidor não conseguiu gravar a inscrição deste aparelho agora, então os avisos podem não chegar: tente de novo em instantes.",
      );
    if (r.situacao === "recusado")
      return t(
        "O servidor recusou a inscrição deste aparelho, então os avisos não vão chegar: o interruptor de Push voltou a ficar desligado.",
      );
    if (r.situacao !== "ignorado" || !ehMotivoDoAparelho(r.motivo)) return null;
    switch (r.motivo) {
      case "sem_service_worker":
        return t(
          "Este navegador não registrou o service worker dos avisos: com o site fechado, este aparelho não recebe aviso.",
        );
      case "sem_vapid":
        return null;
      case "inscricao_incompleta":
        return t(
          "O navegador não devolveu os dados completos da inscrição de Push deste aparelho, então os avisos não vão chegar: o interruptor voltou a ficar desligado.",
        );
      case "navegador_recusou":
        return t(
          "O navegador recusou criar a inscrição de Push deste aparelho, então os avisos não vão chegar: o interruptor voltou a ficar desligado.",
        );
    }
  }

  /**
   * O CAMINHO DE AÇÃO DA INSCRIÇÃO RECUSADA (issue #3116).
   *
   * A inscrição que este navegador tem pode ser ANTIGA, de um serviço de push
   * que a rota não aceita mais: reaproveitá-la repete a mesma recusa para
   * sempre, e a pessoa nunca mais liga os alertas. Aqui a inscrição velha é
   * desfeita e outra nasce — o navegador emite o endpoint do serviço que ele
   * usa hoje. Se a recusa for de outra natureza, o resultado volta recusado e o
   * interruptor cai de novo; nada fica prometido sem prova.
   */
  async function refazerInscricao(category: NotifyCategory) {
    if (!algumPushLigado(gravarCanal(category, "push", true))) return;
    const resultado = await syncPushSubscription({ refazer: true });
    setLinhaDaRecusa(category);
    if (pushNaoEntrega(resultado)) gravarCanal(category, "push", false);
    setRecusaDoPush(resultado && textoDaInscricao(resultado) ? resultado : null);
  }

  async function onToggle(category: NotifyCategory, channel: NotifyChannelPref, on: boolean) {
    if (channel === "push" && on) {
      if (permission !== "granted") {
        const next = await request();
        if (next !== "granted") return;
      }
    }
    const prefsNovas = gravarCanal(category, channel, on);
    if (channel !== "push") return;
    // Cada tipo é um interruptor próprio. O aparelho só sai do push quando
    // todos estão desligados; enquanto algum estiver ligado, a inscrição é
    // regravada com os tipos calados, que o servidor deixa de mandar.
    if (!algumPushLigado(prefsNovas)) {
      setRecusaDoPush(null);
      await encerrarPushDesteAparelho();
      return;
    }
    const resultado = await syncPushSubscription();
    setLinhaDaRecusa(category);
    // ⚠️ DIZER e DESLIGAR são decisões separadas (#3157). Quem decide se o
    // interruptor volta a desligar é `pushNaoEntrega`, pela CAUSA: o servidor
    // ou o navegador recusou a inscrição → desliga o que acabou de ser ligado.
    // Falta de VAPID ou de service worker → a frase diz o que não vai chegar, e
    // o interruptor fica ligado, porque o aviso com a aba aberta não depende
    // deles (ver `MOTIVOS_QUE_DESLIGAM` em `push_client.ts`).
    if (on && pushNaoEntrega(resultado)) gravarCanal(category, "push", false);
    setRecusaDoPush(resultado && textoDaInscricao(resultado) ? resultado : null);
  }

  return (
    <Card className="p-0">
      <table className="w-full text-sm">
        <thead className="border-b">
          <tr>
            <th className="px-4 py-3 text-left font-medium">{t("Categoria")}</th>
            <th className="px-4 py-3 text-center font-medium">{t("Email")}</th>
            <th className="px-4 py-3 text-center font-medium">{t("In-app")}</th>
            <th className="px-4 py-3 text-center font-medium">{t("Push")}</th>
          </tr>
        </thead>
        <tbody>
          {NOTIFY_UI_CATEGORIES.map((cat) => (
            <tr key={cat} className="border-b last:border-0">
              <td className="px-4 py-3">
                {t(LABELS[cat])}
                {cat === "message" && denied ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t(
                      "O navegador bloqueou as notificações. Libere-as nas configurações do site e recarregue.",
                    )}
                  </p>
                ) : null}
                {cat === "message" ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("Cada aviso liga e desliga sozinho no Push. Desligar todos encerra os avisos deste aparelho fora do app.")}
                  </p>
                ) : null}
                {cat === linhaDaRecusa && recusaDoPush !== null ? (
                  <div
                    className={`mt-1 text-xs ${pushNaoEntrega(recusaDoPush) ? "text-destructive" : "text-muted-foreground"}`}
                    data-testid="push-recusado"
                    data-motivo={
                      recusaDoPush.situacao === "ignorado"
                        ? recusaDoPush.motivo
                        : recusaDoPush.situacao
                    }
                    data-codigo={recusaDoPush.situacao === "recusado" ? recusaDoPush.codigo : undefined}
                    role={pushNaoEntrega(recusaDoPush) ? "alert" : "status"}
                  >
                    <p>{textoDaInscricao(recusaDoPush)}</p>
                    {/*
                      A FRASE DO SERVIDOR, e não "Campos inválidos." (#3116): é
                      ela que diz POR QUE este aparelho não foi aceito. Quando a
                      recusa é de serviço de push, o caminho de ação vem junto —
                      refazer a inscrição resolve a inscrição antiga de host que
                      a instalação não entrega mais.
                    */}
                    {(recusaDoPush.situacao === "recusado" ||
                      recusaDoPush.situacao === "indisponivel") &&
                    recusaDoPush.motivo ? (
                      <p className="mt-0.5">{recusaDoPush.motivo}</p>
                    ) : null}
                    {recusaDoPush.situacao === "recusado" &&
                    recusaDoPush.codigo === "push_service_unsupported" ? (
                      <Button
                        variant="link"
                        size="sm"
                        className="mt-1"
                        onClick={() => void refazerInscricao(linhaDaRecusa)}
                      >
                        {t("Refazer a inscrição deste aparelho")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </td>
              <td className="px-4 py-3 text-center">
                <Switch checked={false} disabled aria-label={`${t(LABELS[cat])} via email`} />
              </td>
              <td className="px-4 py-3 text-center">
                {SO_NO_CELULAR.has(cat) ? (
                  // Dentro do app este aviso é o da Central, com som próprio.
                  <span className="text-muted-foreground" title={t("Dentro do app, este aviso aparece na Central de avisos.")}>
                    —
                  </span>
                ) : (
                  <Switch
                    checked={prefs[cat].in_app}
                    onCheckedChange={(on) => void onToggle(cat, "in_app", on)}
                    aria-label={`${t(LABELS[cat])} via in_app`}
                  />
                )}
              </td>
              <td className="px-4 py-3 text-center">
                <Switch
                  // Sem permissão concedida neste aparelho, nenhum aviso sai do
                  // Push — e a inscrição só nasce no toque que pede a permissão.
                  // Mostrar "ligado" aqui (o padrão das preferências) era dizer
                  // que o celular avisa quando ele nunca foi inscrito.
                  checked={permission === "granted" && pushEfetivo(prefs, cat, "push")}
                  disabled={denied || unsupported}
                  onCheckedChange={(on) => void onToggle(cat, "push", on)}
                  aria-label={`${t(LABELS[cat])} via push`}
                  data-testid={cat === "message" ? (prefs.message.push ? "alerts-toggle" : "alerts-enable") : undefined}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
