import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { PassoOperacao } from "@/lib/assistente-gerencial/catalogo/operacao-ia-schema";
export function tituloOperacao(p: PassoOperacao, t: ReturnType<typeof useT>) {
  return {
    pausar_ia: t("Pausar IA nesta conversa"),
    retirar_pausa: t("Retirar pausa da IA"),
    devolver_atendimento: t("Devolver atendimento à IA"),
    sugerir_reativacao: t("Criar sugestão de retomada"),
    agendar_retorno: t("Agendar retorno ao cliente"),
    cancelar_retorno: t("Cancelar retorno agendado"),
    iniciar_fluxo: t("Iniciar acompanhamento publicado"),
  }[p.efeito.acao];
}
export function destinoOperacao(p: PassoOperacao) {
  if ("canal" in p.efeito) return "/app/inbox?id=" + p.id;
  if (p.efeito.acao === "sugerir_reativacao") return "/app/kanban";
  if (p.efeito.acao === "iniciar_fluxo") return "/app/ai/followups/" + p.efeito.fluxo.id;
  return "/app/ai/followups";
}
export function ResumoDaOperacao({ p, conferido }: { p: PassoOperacao; conferido: boolean }) {
  const tag = useTagDeIdioma(),
    t = useT(),
    e = p.efeito;
  return (
    <div className="space-y-1 break-words">
      <strong>{tituloOperacao(p, t)}</strong>
      <p>
        {p.pessoa} · {p.fichaId.slice(0, 8)}
      </p>
      {"canal" in e ? (
        <>
          <p>
            {e.canal} · {p.id.slice(0, 8)}
            {!conferido && e.dono && " · " + (e.atendente || e.dono.slice(0, 8))}
          </p>
          {!conferido && (
            <p>
              {e.acao === "pausar_ia"
                ? e.dono
                  ? t("A pessoa responsável continua com a conversa.")
                  : t("Você assume esta conversa ao pausar a IA.")
                : e.acao === "retirar_pausa"
                  ? t("A IA poderá atender a próxima mensagem. Não há atendente atribuído.")
                  : t(
                      "O atendimento volta à IA. A conversa fica sem responsável humano e perde a trava temporária.",
                    )}
            </p>
          )}
        </>
      ) : e.acao === "sugerir_reativacao" ? (
        <>
          <p>
            {e.titulo} · {e.horas} h
          </p>
          <p>{t("A equipe decide se vai retomar o contato. Esta sugestão não envia mensagem.")}</p>
        </>
      ) : e.acao === "iniciar_fluxo" ? (
        <>
          <p>
            {e.fluxo.nome} · {e.fluxo.versao.slice(0, 8)}
          </p>
          {!conferido && (
            <p>{t("O fluxo começa após a confirmação e pode enviar mensagens ao cliente.")}</p>
          )}
        </>
      ) : (
        <>
          <time dateTime={e.quando}>
            {new Date(e.quando).toLocaleString(tag, { timeZoneName: "short" })}
          </time>
          <p>{e.acao === "agendar_retorno" ? e.promessa : e.assunto}</p>
          <p>{e.motivo}</p>
          {!conferido && (
            <p>
              {e.acao === "agendar_retorno"
                ? t(
                    "Este retorno pode enviar uma mensagem ao cliente. O horário efetivo pode variar.",
                  )
                : t("Só o retorno indicado será cancelado.")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
