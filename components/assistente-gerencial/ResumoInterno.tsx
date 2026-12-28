"use client";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { valorDaComanda, type Interna } from "@/lib/assistente-gerencial/empresa/internas-schema";
export function ResumoInterno({
  q,
  anterior,
  afetadas,
}: {
  q: Interna;
  afetadas?: string[];
  anterior?: string | null;
}) {
  const t = useT(),
    idioma = useTagDeIdioma();
  const valor = (x: number) =>
    (x / 100).toLocaleString(idioma, {
      style: "currency",
      currency: "moeda" in q ? q.moeda : "BRL",
    });
  switch (q.acao) {
    case "unir_fichas":
      return (
        <div className="break-words">
          <strong>{t("Unir duas fichas da mesma pessoa sem opção de desfazer")}</strong>
          <p>
            {t("Manter como principal")} · {q.contato}
          </p>
          <p>
            {t("Absorver como duplicada")} · {q.duplicada}
          </p>
          <p>
            {t(
              "Histórico, vínculos e etiquetas serão reunidos. Conflitos podem deixar vínculos na ficha anterior.",
            )}
          </p>
        </div>
      );
    case "registrar_recusa_de_ofertas":
      return (
        <div className="break-words">
          <strong>
            {t("Registrar recusa de marketing")} · {q.contato}
          </strong>
          <p>
            {t(
              "A pessoa informou que não tem interesse. Isso também encerra negócios e acompanhamentos de prospecção aplicáveis.",
            )}
          </p>
        </div>
      );
    case "etiqueta_em_lote":
      return (
        <div className="break-words">
          <strong>
            {q.operacao === "adicionar"
              ? t("Adicionar etiqueta aos contatos")
              : t("Remover etiqueta dos contatos")}{" "}
            · {q.etiqueta}
          </strong>
          {q.retomar && afetadas ? (
            <>
              <p>
                {t("Já atualizado")} · {q.contatos.filter((x) => !afetadas.includes(x)).join(", ")}
              </p>
              <p>
                {t("Aplicar agora")} · {afetadas.join(", ")}
              </p>
            </>
          ) : (
            <p>
              {q.contatos.length} · {q.contatos.join(", ")}
            </p>
          )}
        </div>
      );
    case "meu_idioma":
      return (
        <p>
          {t("Alterar só o idioma do meu perfil")} · {q.idioma}
        </p>
      );
    case "alterar_secao_proposta":
      return (
        <div className="break-words">
          <strong>
            {t("Substituir seção no modelo ativo")} · {q.nome} · v{anterior}
          </strong>
          <p>{q.secao}</p>
          <p className="whitespace-pre-wrap">{q.texto}</p>
        </div>
      );
    case "entrar_na_espera":
    case "sair_da_espera":
      return (
        <div className="break-words">
          <strong>
            {q.acao === "entrar_na_espera"
              ? t("Inscrever na lista de espera")
              : t("Retirar da lista de espera")}
          </strong>
          <p>
            {q.contato} · {q.servico}
          </p>
          {q.acao === "entrar_na_espera" && (
            <>
              <p>
                {t(
                  "Confirmo a autorização para avisos de vaga. Qualquer horário e profissional, sem reserva.",
                )}
              </p>
              <p>{q.confirmacao}</p>
            </>
          )}
        </div>
      );
    case "abrir_comanda":
      return (
        <div className="break-words">
          <strong>
            {q.retomar
              ? t("Completar comanda aberta sem receber pagamento")
              : t("Abrir comanda sem receber pagamento")}{" "}
            · {q.contato}
          </strong>
          {q.itens.map((i, n) => (
            <p key={n}>
              {q.retomar && (
                <strong>{n < Number(anterior) ? t("Já salvo") : t("Incluir")} · </strong>
              )}
              {i.descricao} · {i.quantidade} × {valor(i.unitario_centavos)}
            </p>
          ))}
          <strong>{valor(valorDaComanda(q.itens))}</strong>
        </div>
      );
    case "contrato_fixo":
      return (
        <div className="break-words">
          <strong>
            {t("Criar contrato de honorários fixos")} · {q.negocio}
          </strong>
          <p>
            {valor(q.valor_centavos)} · {t("Sem parcelas ou cobrança")}
          </p>
        </div>
      );
    case "parcelas_de_honorarios":
      return (
        <div className="break-words">
          <strong>
            {q.retomar
              ? t("Completar parcelas pendentes sem receber pagamento")
              : t("Registrar parcelas sem receber pagamento")}{" "}
            · {q.negocio}
          </strong>
          {q.parcelas.map((p, i) => (
            <p key={p.vencimento}>
              {q.retomar && (
                <strong>{i < Number(anterior) ? t("Já salvo") : t("Incluir")} · </strong>
              )}
              {i + 1}. {p.vencimento} · {valor(p.valor_centavos)}
            </p>
          ))}
          <strong>{valor(q.parcelas.reduce((s, p) => s + p.valor_centavos, 0))}</strong>
        </div>
      );
    case "horarios_do_hotel":
      return (
        <div>
          <strong>
            {t("Entrada e saída no horário do hotel")} · {q.hotel}
          </strong>
          <p>
            {anterior} → {q.entrada} / {q.saida}
          </p>
        </div>
      );
    case "situacao_da_ouvidoria":
      return (
        <p>
          <strong>
            {q.situacao === "em_analise"
              ? t("Iniciar análise na ouvidoria")
              : t("Concluir protocolo na ouvidoria")}
          </strong>{" "}
          · {q.protocolo}
        </p>
      );
    case "alterar_pergunta":
      return (
        <div className="break-words">
          <strong>
            {t("Trocar pergunta no rascunho")} · {q.nome}
          </strong>
          <p>
            <del>{q.atual}</del>
          </p>
          <p>
            <ins>{q.nova}</ins>
          </p>
        </div>
      );
    case "roteiro_de_atendimento":
      return (
        <div className="break-words">
          <strong>
            {t("Roteiro em rascunho com perguntas obrigatórias")} · {q.nome}
          </strong>
          {q.perguntas.map((x, i) => (
            <p key={i}>
              {i + 1}. {x}
            </p>
          ))}
        </div>
      );
    case "editar_habilidade":
      return (
        <div className="break-words">
          <strong>
            {t("Substituir instrução da habilidade em uso")} · {q.nome}
          </strong>
          <p>
            {t("Afeta os agentes que usam a habilidade. Os critérios de ativação serão mantidos.")}
          </p>
          <p className="whitespace-pre-wrap">{q.instrucao}</p>
        </div>
      );
  }
}
