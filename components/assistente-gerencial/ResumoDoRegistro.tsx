import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { useT } from "@/hooks/i18n/useT";
import type { PassoRegistro } from "@/lib/assistente-gerencial/catalogo/registro-comercial-schema";
export function ResumoDoRegistro({
  efeito: e,
  conferido,
}: {
  efeito: PassoRegistro["efeito"];
  conferido: boolean;
}) {
  const tag = useTagDeIdioma(),
    t = useT();
  if (e.acao === "apagar_tarefa") {
    const tarefa = e.alvo.antes;
    return (
      <div className="space-y-1 wrap-anywhere">
        <strong>{t("Apagar tarefa definitivamente")}</strong>
        <p>
          {tarefa.titulo} · {e.alvo.id.slice(0, 8)}
        </p>
        <p>
          {[
            e.alvo.pessoa,
            e.alvo.negocio,
            tarefa.responsavel?.nome,
            tarefa.prazo && new Date(tarefa.prazo).toLocaleString(tag),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {!conferido && (
          <p className="font-medium text-destructive">
            {t("A exclusão não pode ser desfeita. Para manter o histórico, conclua a tarefa.")}
          </p>
        )}
      </div>
    );
  }
  const a = e.alvo;
  const campos = {
    name: t("Nome"),
    email: t("E-mail"),
    phone_number: t("Telefone"),
    birthdate: t("Data de nascimento"),
  };
  return (
    <div className="space-y-1 wrap-anywhere">
      <strong>
        {a.origem === "contato"
          ? t("Contato")
          : a.origem === "negocio"
            ? t("Negócio")
            : t("Conversa")}{" "}
        · {a.nome}
      </strong>
      {a.origem !== "contato" && (
        <p>
          {a.pessoa} · {a.id.slice(0, 8)}
        </p>
      )}
      {e.acao === "marcar" && (
        <>
          <p>{t("Revisar marcadores")}</p>
          <p>
            {a.marcadores.join(", ") || "—"} → {e.depois.join(", ") || "—"}
          </p>
        </>
      )}
      {e.acao === "propor_dado" && (
        <>
          <p>
            {t("Sugerir dado na ficha")} · {campos[e.campo]} · {e.valor}
          </p>
          <p>{t("A ficha só muda quando alguém aprovar a sugestão.")}</p>
        </>
      )}
      {e.acao === "participante" && (
        <>
          <p>
            {e.modo === "vincular" ? t("Vincular participante") : t("Desvincular participante")} ·{" "}
            {e.contato.nome}
          </p>
          <p>
            {e.anterior ? (e.anterior.papel ?? t("Sem função definida")) : "—"} →{" "}
            {e.modo === "desligar" ? "—" : (e.papel ?? t("Sem função definida"))}
          </p>
        </>
      )}
      {e.acao === "retomar_negocio" && (
        <>
          <p>
            {t("Criar nova tentativa de venda")} · {e.destino.nome}
          </p>
          <p>{t("O negócio original permanece encerrado.")}</p>
        </>
      )}
      {e.acao === "encerrar_negocio" && (
        <>
          <p>
            {e.resultado === "won" ? t("Registrar negócio ganho") : t("Registrar negócio perdido")}
          </p>
          <p>
            {a.etapa} → {e.destino.nome}
          </p>
          {e.motivo && <p>{e.resultado === "lost" ? rotuloDoMotivoDePerda(e.motivo) : e.motivo}</p>}
        </>
      )}
      {!conferido &&
        (e.acao === "encerrar_negocio" ||
          e.acao === "retomar_negocio" ||
          (e.acao === "marcar" &&
            a.origem !== "conversa_selecionada" &&
            e.adicionar.length > 0)) && (
          <p>{t("Esta alteração pode iniciar automações da empresa.")}</p>
        )}
    </div>
  );
}
