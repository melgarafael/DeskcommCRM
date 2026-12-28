import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { PassoEditarTarefa } from "@/lib/assistente-gerencial/catalogo/tarefas-da-equipe-schema";

export function ResumoEdicaoTarefa({ passo }: { passo: PassoEditarTarefa }) {
  const tag = useTagDeIdioma(),
    t = useT();
  const { antes: a, depois: b } = passo;
  const situacoes = {
    pending: t("Pendente"),
    in_progress: t("Em andamento"),
    done: t("Concluída"),
    cancelled: t("Cancelada"),
  };
  const prioridades = {
    low: t("Baixa"),
    medium: t("Média"),
    high: t("Alta"),
    urgent: t("Urgente"),
  };
  const prazo = (valor: string | null) =>
    valor
      ? new Date(valor).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" })
      : t("Sem prazo");
  const dono = (x: typeof a) => x.responsavel?.nome ?? t("Sem responsável");
  return (
    <div>
      <strong>
        {t("Editar tarefa")} · {a.titulo}
      </strong>
      <p>{[passo.pessoa, passo.negocio, passo.id.slice(0, 8)].filter(Boolean).join(" · ")}</p>
      {a.titulo !== b.titulo && (
        <p>
          {t("Título")} · {a.titulo} → {b.titulo}
        </p>
      )}
      <p>
        {t("Responsável")} · {dono(a)}
        {a.responsavel?.id !== b.responsavel?.id && <> → {dono(b)}</>}
      </p>
      <p>
        {t("Situação")} · {situacoes[a.situacao]}
        {a.situacao !== b.situacao && <> → {situacoes[b.situacao]}</>}
      </p>
      <p>
        {t("Prioridade")} · {prioridades[a.prioridade]}
        {a.prioridade !== b.prioridade && <> → {prioridades[b.prioridade]}</>}
      </p>
      <p>
        {t("Prazo")} · {prazo(a.prazo)}
        {a.prazo !== b.prazo && <> → {prazo(b.prazo)}</>}
      </p>
    </div>
  );
}
