"use client";
import Link from "next/link";
import type { PassoEmpresa } from "@/lib/assistente-gerencial/implantacao-schema";
import { useT } from "@/hooks/i18n/useT";

export function caminhoRecurso(p: PassoEmpresa) {
  const base = {
    agente: "/app/ai/agents/",
    fluxo: "/app/ai/followups/",
    automacao: "/app/webhooks/automacoes/",
    material: "/app/ai/knowledge/sources/",
    funil: "/app/pipelines/",
  };
  return base[p.conteudo.recurso] + p.id;
}
export function DependenciasDaEmpresa({
  estado,
}: {
  estado: { canal: boolean | null; credencial: boolean | null };
}) {
  const t = useT();
  return (
    <div className="my-2 space-y-1 text-xs">
      <p>
        {t(
          "Agentes e acompanhamentos novos ficam em rascunho. Automações novas ficam pausadas. Não haverá envio.",
        )}
      </p>
      <p>{t("Antes de publicar, confira o provedor, o canal e a indexação dos materiais.")}</p>
      {estado.credencial === false && (
        <p>
          <Link href="/app/ai/providers" className="underline">
            {t("Nenhuma credencial validada encontrada. Abra IA › Provedores.")}
          </Link>
        </p>
      )}
      {estado.canal === false && (
        <p>
          <Link href="/app/connections" className="underline">
            {t("Nenhum canal de mensagens conectado. Abra Conexões.")}
          </Link>
        </p>
      )}
      {(estado.credencial === null || estado.canal === null) && (
        <p>{t("Não foi possível conferir todas as dependências com seu acesso.")}</p>
      )}
    </div>
  );
}
export function ResumoImplantacao({ p }: { p: PassoEmpresa }) {
  const t = useT(),
    r = p.conteudo;
  const tipo = {
    agente: t("Agente"),
    fluxo: t("Follow-up"),
    material: t("Material"),
    automacao: t("Automação"),
    funil: t("Funil"),
  };
  return (
    <div className="inline [overflow-wrap:anywhere] break-words">
      <strong>
        {p.modo === "usar"
          ? t("Reaproveitar")
          : p.modo === "vincular"
            ? t("Acrescentar vínculos ao rascunho")
            : t("Criar")}{" "}
        · {tipo[r.recurso]} · {r.nome}
      </strong>
      {r.recurso === "funil" && <p>{p.etapas.map((e) => e.name).join(" → ")}</p>}
      {r.recurso === "material" &&
        r.itens?.map((i, k) => (
          <p key={k}>
            {i.pergunta} · {i.resposta}
          </p>
        ))}
      {r.recurso === "agente" && (
        <>
          {r.instrucoes && <p className="whitespace-pre-wrap">{r.instrucoes}</p>}
          {r.funil && (
            <p>
              {t("Funil")} · {r.funil}
            </p>
          )}
          {r.fluxo && (
            <p>
              {t("Follow-up")} · {r.fluxo}
            </p>
          )}
          {r.materiais.length > 0 && (
            <p>
              {t("Materiais")} · {r.materiais.join(", ")}
            </p>
          )}
          {!!r.ferramentas?.length && (
            <p>
              {t("Capacidades")} · {r.ferramentas.join(", ")}
            </p>
          )}
        </>
      )}
      {r.recurso === "fluxo" &&
        r.etapas?.map((e, i) => (
          <p key={i}>
            {e.espera_minutos} min → {e.acao === "mensagem" ? t("Mensagem") : t("Lembrete interno")}{" "}
            · {e.texto}
            {e.acao === "lembrete" && (
              <>
                {" "}
                · {t("Prazo em dias")} {e.vence_em_dias}
              </>
            )}
          </p>
        ))}
      {r.recurso === "automacao" && (
        <>
          {p.exclusoes_simuladas && (
            <p>
              {t("Simulação dos filtros sem envio. Um caso aceito. Casos excluídos")} ·{" "}
              {p.exclusoes_simuladas}
            </p>
          )}
          <p>
            {
              {
                "lead.created": t("Negócio novo"),
                "lead.stage_changed": t("Mudança de etapa"),
                "lead.won": t("Negócio ganho"),
                "lead.lost": t("Negócio perdido"),
                "contact.tag_added": t("Etiqueta adicionada"),
              }[r.evento]
            }
            {r.recorte && (
              <>
                {" "}
                · {r.recorte.funil} {r.recorte.etapa}
              </>
            )}
          </p>
          {r.etiqueta && (
            <p>
              {t("Etiqueta exigida no contato")} · {r.etiqueta}
            </p>
          )}
          <p>
            {r.efeito.acao === "tarefa" ? (
              <>
                {t("Tarefa para o responsável do negócio")} · {r.efeito.titulo} ·{" "}
                {t("Prazo em dias")} {r.efeito.vence_em_dias}
              </>
            ) : r.efeito.acao === "iniciar" ? (
              <>
                {t("Iniciar acompanhamento")} · {r.efeito.fluxo}
              </>
            ) : (
              <>
                {t("Adicionar etiqueta")} · {r.efeito.etiqueta}
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}
