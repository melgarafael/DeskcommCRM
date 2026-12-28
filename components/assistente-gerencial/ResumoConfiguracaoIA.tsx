import { useT } from "@/hooks/i18n/useT";
import type { PassoIA } from "@/lib/assistente-gerencial/catalogo/configuracao-de-ia-schema";

export function ResumoConfiguracaoIA({ passo }: { passo: PassoIA }) {
  const t = useT(),
    q = passo.pedido;
  return (
    <div className="space-y-1 break-words">
      <strong>
        {q.tipo === "memoria"
          ? t("Memória ativa da empresa")
          : q.tipo === "material"
            ? t("Material de perguntas e respostas")
            : q.tipo === "acervo"
              ? t("Acervo do rascunho")
              : t("Intenções do roteador")}{" "}
        · {q.nome}
      </strong>
      {passo.reaproveitar && <p>{t("Já corresponde ao pedido. Manter configuração.")}</p>}
      {q.tipo === "memoria" && (
        <>
          <p className="whitespace-pre-wrap">{q.texto}</p>
          <p>
            {t("Validade")} · {q.validade ?? t("Sem prazo")}
          </p>
        </>
      )}
      {q.tipo === "material" && (
        <ul>
          {q.itens.map((item, i) => (
            <li key={i}>
              <strong>{item.pergunta}</strong>
              <p className="whitespace-pre-wrap">{item.resposta}</p>
            </li>
          ))}
        </ul>
      )}
      {q.tipo === "acervo" && (
        <p>
          {t("Adicionar ao rascunho")} · {q.materiais.join(", ")}
        </p>
      )}
      {q.tipo === "roteador" && (
        <>
          <p>
            {q.canal} ·{" "}
            {passo.reaproveitar
              ? t("Conferir destinos existentes")
              : t("Configurar com roteamento pausado")}
          </p>
          <ul>
            {q.intencoes.map((i) => (
              <li key={i.nome}>
                <strong>
                  {i.nome} → {i.agente}
                </strong>
                <p>{i.descricao}</p>
                {i.exemplos.length > 0 && <p>{i.exemplos.join(" · ")}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
