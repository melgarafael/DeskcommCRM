"use client";
import Link from "next/link";
import { catalogEntry } from "@/lib/mcp/tools/catalog";
import type { Rascunho } from "@/lib/assistente-gerencial/catalogo/plano";
function destino(p: Rascunho) {
  const caminhos = {
    agente: "/app/ai/agents/",
    fluxo: "/app/ai/followups/",
    automacao: "/app/webhooks/automacoes/",
  };
  return caminhos[p.conteudo.recurso] + p.id;
}
function ResumoDoRascunho({ p }: { p: Rascunho }) {
  const t = useT(),
    r = p.conteudo;
  const titulo =
    r.recurso === "agente"
      ? t("Agente pausado")
      : r.recurso === "fluxo"
        ? t("Follow-up em rascunho")
        : t("Regra pausada");
  return (
    <>
      <strong>
        {p.versao ? t("Conferir existente") : t("Criar")} · {titulo} · {r.nome}
      </strong>
      {r.recurso === "agente" && (
        <>
          <p className="whitespace-pre-wrap">{r.instrucoes}</p>
          {p.destino ? (
            <p>
              {t("Funil autorizado")} · {p.destino.funil.nome}
            </p>
          ) : r.ferramentas?.length ? (
            <p>
              {t("Sem funil autorizado. As ações que dependem de um negócio ficam bloqueadas.")}
            </p>
          ) : null}
          {r.ferramentas?.length ? (
            <>
              <p>{t("Capacidades que este agente poderá usar após a publicação")}</p>
              <ul className="list-disc pl-5">
                {r.ferramentas.map((id) => {
                  const ferramenta = catalogEntry(id);
                  return (
                    <li key={id}>
                      {ferramenta ? t(ferramenta.rotulo) : id}
                      {ferramenta?.risco === "critico" && <> · {t("Ação crítica")}</>}
                    </li>
                  );
                })}
              </ul>
              <p>{t("Confira o canal e teste o rascunho antes de publicar.")}</p>
            </>
          ) : (
            <p>{t("Sem canal e sem ferramentas. Confira o modelo e teste no editor.")}</p>
          )}
          {r.fluxo && (
            <p>
              {t("Follow-up vinculado, uso desligado")} · {r.fluxo}
            </p>
          )}
        </>
      )}
      {r.recurso === "fluxo" && (
        <>
          <p>
            {t(
              "Início manual ou por regra. Pausa no atendimento humano e cancelamento por resposta habilitados.",
            )}
          </p>
          {r.etapas.some((e) => e.acao === "lembrete") && (
            <p>
              {t(
                "Se houver vários negócios, o lembrete usa o atualizado mais recentemente para o contato. Sem responsável, a tarefa não é criada.",
              )}
            </p>
          )}
          <ol>
            {r.etapas.map((e, i) => (
              <li key={i} className="mt-1">
                +{" "}
                {e.espera_minutos % 1440 === 0
                  ? e.espera_minutos / 1440 + " d"
                  : e.espera_minutos % 60 === 0
                    ? e.espera_minutos / 60 + " h"
                    : e.espera_minutos + " min"}{" "}
                →{" "}
                {e.acao === "mensagem"
                  ? t("Mensagem ao cliente")
                  : t("Lembrete interno para o dono do negócio")}
                {e.acao === "lembrete" && (
                  <>
                    {" "}
                    · {t("Prazo em dias")} · {e.vence_em_dias}
                  </>
                )}
                <p className="whitespace-pre-wrap">{e.texto}</p>
              </li>
            ))}
          </ol>
        </>
      )}
      {r.recurso === "automacao" && (
        <>
          <p>
            {r.evento === "lead.created"
              ? t("Negócio novo")
              : r.evento === "lead.won"
                ? t("Negócio ganho")
                : r.evento === "lead.stage_changed"
                  ? t("Mudança de etapa")
                  : r.evento === "contact.phone_added"
                    ? t("Quando o contato ganhar um telefone")
                    : r.evento === "contact.tag_added"
                      ? t("Quando o contato ganhar uma etiqueta")
                      : t("Negócio perdido")}{" "}
            ·{" "}
            {p.destino ? (
              <>
                {t("Funil existente")} · {p.destino.funil.nome}
                {p.destino.etapa && (
                  <>
                    {" "}
                    · {t("Etapa de destino")} · {p.destino.etapa.nome}
                  </>
                )}
              </>
            ) : r.evento.startsWith("contact.") ? (
              t("Ficha do contato")
            ) : (
              t("Qualquer funil")
            )}
          </p>
          {r.etiqueta && (
            <p>
              {t("Etiqueta exigida no contato")} · {r.etiqueta}
            </p>
          )}
          {r.efeito.acao === "iniciar" && (
            <p>{t("Publique o follow-up antes de ativar a regra vinculada.")}</p>
          )}
          <p>
            {r.efeito.acao === "primeira_mensagem" ? (
              <>
                {t("Canal de saída")} · {p.canal_saida?.nome} · {t("Etiqueta de autorização")} ·{" "}
                {r.efeito.autorizacao}
                <br />
                {r.efeito.texto}
                <br />
                {t("Uma vez por contato. Pular se houver compromisso.")}
                {p.canal_saida?.primeiro_contato && (
                  <>
                    {" "}
                    {t(
                      "A regra pode iniciar uma conversa no canal escolhido após a autorização do contato, inclusive quando a resposta vier de outro canal.",
                    )}
                  </>
                )}
              </>
            ) : r.efeito.acao === "tarefa_de_entrada" ? (
              <>
                {t("Somente negócios novos da entrada")} · {p.captacao?.entrada.nome}
                <br />
                {t("Tarefa")} · {r.efeito.titulo} · {t("Prazo em dias")} {r.efeito.vence_em_dias}
                <br />
                {p.captacao?.responsavel
                  ? t("Responsável") + " · " + p.captacao.responsavel.nome
                  : t("Para o vendedor do negócio. Sem vendedor, a tarefa não é criada.")}
                {!p.captacao?.entrada.ativa && (
                  <>
                    <br />
                    {t("A entrada está pausada. Ativar a regra não ativa a entrada.")}
                  </>
                )}
              </>
            ) : r.efeito.acao === "tarefa" ? (
              <>
                {t("Tarefa imediata para o dono do negócio que gerou o evento")} · {r.efeito.titulo}{" "}
                · {t("Prazo em dias")} · {r.efeito.vence_em_dias}.{" "}
                {t("Sem responsável, a tarefa não é criada.")}
              </>
            ) : r.efeito.acao === "etiquetar" ? (
              t("Adicionar etiqueta") + " · " + r.efeito.etiqueta
            ) : (
              t("Iniciar follow-up sem substituir outro em andamento") + " · " + r.efeito.fluxo
            )}
          </p>
        </>
      )}
    </>
  );
}

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { ResumoDoRegistro } from "./ResumoDoRegistro";
import { telaDoRegistro } from "@/lib/assistente-gerencial/catalogo/registro-comercial-schema";
import { ResumoEdicaoTarefa } from "./ResumoEdicaoTarefa";
import { ResumoConfiguracaoIA } from "./ResumoConfiguracaoIA";
import { telasDaConfiguracao } from "@/lib/assistente-gerencial/catalogo/configuracao-de-ia-schema";
import { ResumoAcaoCampanha, ResumoComercial, destinoComercial } from "./ResumoComercial";
import { useT } from "@/hooks/i18n/useT";
import { ResumoDaOperacao, destinoOperacao } from "./ResumoDaOperacao";
import type { Passo } from "@/lib/assistente-gerencial/catalogo/plano";
export function ResumoDoCatalogo({
  p,
  fuso,
  conferido,
}: {
  p: Passo;
  fuso: string;
  conferido: boolean;
}) {
  const tag = useTagDeIdioma(),
    t = useT();
  if (p.tipo === "vinculo_da_regra")
    return (
      <div>
        <strong>
          {t("Adicionar follow-up à regra pausada")} · {p.nomes.regra}
        </strong>
        <p>
          {t("Follow-up")} · {p.nomes.fluxo}
        </p>
        <p>
          {t("Agente")} · {p.nomes.agente}
        </p>
        <p>
          {t(
            "Ao ativar a regra pelo editor, ela tentará iniciar este follow-up após as ações existentes.",
          )}
        </p>
      </div>
    );
  if (p.tipo === "etiqueta_da_regra")
    return (
      <>
        <strong>
          {t("Trocar a etiqueta adicionada ao contato")} · {p.nome}
        </strong>
        <p>
          {t("Em negócios novos, a regra verifica a etiqueta do contato.")} {p.entrada}
        </p>
        <p>
          {p.antes} → {p.depois}
        </p>
        <p>
          {p.ativa
            ? t(
                "A regra ativa usará a nova etiqueta quando avaliar eventos elegíveis, inclusive os que estiverem na fila.",
              )
            : t("A regra continuará pausada após salvar.")}
        </p>
      </>
    );
  if (p.tipo === "retomada")
    return (
      <>
        <strong>
          {t("Retomar acompanhamento")} · {p.nome}
        </strong>
        <p>
          {t("Contato")} · {p.pessoa || p.contatoId.slice(0, 8)}
        </p>
        <p>
          {p.esperaMs > 0 ? (
            <>
              {t("Espera restante")} ·{" "}
              {p.esperaMs % 3600000 === 0
                ? `${p.esperaMs / 3600000} h`
                : p.esperaMs % 60000 === 0
                  ? `${p.esperaMs / 60000} min`
                  : `${Math.ceil(p.esperaMs / 1000)} s`}
            </>
          ) : (
            t("A próxima avaliação pode ocorrer imediatamente.")
          )}
        </p>
        <p>{t("O motor poderá enviar mensagens ou executar outras ações do fluxo.")}</p>
      </>
    );
  if (p.tipo === "agente") {
    const op = p.operacao;
    return (
      <>
        <strong>
          {p.nome} · v{p.numero} · {t("Rascunho")}
        </strong>
        {op.tipo === "teste" ? (
          <>
            <p>{t("Fala fictícia para o agente")}</p>
            <blockquote className="whitespace-pre-wrap">{op.fala}</blockquote>
            <p>
              {t(
                "O teste usa o modelo do agente e pode consumir créditos. A resposta fica aqui e no histórico de testes.",
              )}
            </p>
          </>
        ) : (
          <>
            {op.trecho && (
              <>
                <p>{t("Trecho atual")}</p>
                <blockquote className="whitespace-pre-wrap">{op.trecho}</blockquote>
              </>
            )}
            <p>{op.trecho ? t("Substituir por") : t("Acrescentar às instruções")}</p>
            <blockquote className="whitespace-pre-wrap">{op.texto}</blockquote>
          </>
        )}
      </>
    );
  }
  if (p.tipo === "usar_fluxo")
    return (
      <strong className="block">
        {t("Reutilizar follow-up existente")} · {p.nome}
      </strong>
    );
  if (p.tipo === "publicacao")
    return (
      <>
        <strong>
          {t("Publicar acompanhamento")} · {p.nome}
        </strong>
        <p>{t(p.anterior ? "Nova versão para as próximas inscrições" : "Primeira publicação")}</p>
        <p>
          {t("Tipos de início e etapas do rascunho")} · {t(p.gatilho)} · {p.total}
        </p>
        {p.alcance.map((a) => (
          <p key={a.rotulo}>
            {t(a.rotulo)} · {a.valor}
          </p>
        ))}
        <ul>
          {p.passos.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
        <Link
          className="underline"
          href={"/app/ai/followups/" + p.id}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("Ver desenho completo")}
        </Link>
        <p>
          {t("Regras ativas vinculadas")} · {p.regras.total} {p.regras.nomes.join(", ")}
        </p>
        <p>
          {t("Agentes publicados e habilitados vinculados")} · {p.agentes.total}{" "}
          {p.agentes.nomes.join(", ")}
        </p>
        <p>
          {t(
            "A publicação habilita o acompanhamento. Inscrições em andamento conservam sua versão.",
          )}
        </p>
        {p.seguinte && (
          <p>
            {t("Depois de publicar, revisar a ativação da regra")} · {p.seguinte.nome}
          </p>
        )}
      </>
    );
  if (p.tipo === "espera")
    return (
      <>
        <strong>
          {t("Alterar espera no rascunho")} · {p.nome}
        </strong>
        <p>
          {p.rotulo} · {p.antes} min → {p.depois} min
        </p>
      </>
    );
  if (p.tipo === "rascunho") return <ResumoDoRascunho p={p} />;
  if (p.tipo === "regra")
    return (
      <>
        <strong>
          {p.ativa ? t("Reativar regra") : t("Pausar regra")} · {p.nome}
        </strong>
        {p.acompanhamento ? (
          <>
            <p>
              {t(
                p.acompanhamento.evento === "lead.won"
                  ? "Negócio ganho"
                  : p.acompanhamento.evento === "lead.lost"
                    ? "Negócio perdido"
                    : "Negócio novo",
              )}{" "}
              ·{" "}
              {p.entrada ? (
                <>
                  {t("Etiqueta exigida no contato")} · {p.entrada}
                </>
              ) : (
                t("Qualquer contato cujo negócio dispare esse evento.")
              )}
            </p>
            {p.saida && (
              <p>
                {t("Adicionar etiqueta")} · {p.saida}
              </p>
            )}
            <p>
              {t("Follow-up")} ·{" "}
              <a className="underline" href={"/app/ai/followups/" + p.acompanhamento.id}>
                {p.acompanhamento.nome}
              </a>
            </p>
            <p>
              {t(
                "O acompanhamento usa a conversa e o canal do atendimento associado ao evento. A inscrição segue a versão publicada naquele momento.",
              )}
            </p>
            <p>
              {t("Passos da versão publicada")} ·{" "}
              {p.acompanhamento.tipos_de_passo.map((tipo) => t(tipo)).join(", ")}
            </p>
          </>
        ) : (
          <p>
            {t("Negócio novo")} → {t("Etiqueta exigida no contato")} · {p.entrada} →{" "}
            {t("Adicionar etiqueta")} · {p.saida}
          </p>
        )}
        {p.pendentes !== undefined && (
          <p>
            {t("Eventos do gatilho ainda em avaliação, antes do filtro")} · {p.pendentes}.{" "}
            {t("A fila pode mudar até a ativação. Cada evento ainda passa pelos filtros da regra.")}
          </p>
        )}
      </>
    );
  if (p.tipo === "sugerir_campo")
    return (
      <div className="space-y-1 wrap-anywhere">
        <strong>
          {p.pessoa} · {p.nome}
        </strong>
        <p>
          {p.rotulo} · {String(p.atual ?? "—")} → {String(p.proposto)}
        </p>
        <blockquote className="border-l-2 pl-2">
          {p.arquivo} · “{p.trecho}”
        </blockquote>
        <p>
          {t("A sugestão vai para revisão no negócio. O cartão só muda após a aprovação do campo.")}
        </p>
      </div>
    );
  if (p.tipo === "diagnostico_comercial") {
    const nomes = {
      segmento: t("Segmento"),
      cnpj: "CNPJ",
      resumo: t("Diagnóstico da empresa"),
      oferta: t("Oferta sugerida"),
    };
    return (
      <div className="space-y-1 wrap-anywhere">
        <strong>
          {t("Diagnóstico da empresa")} · {p.nome}
        </strong>
        {(["segmento", "cnpj", "resumo", "oferta"] as const).map(
          (k) =>
            p.antes[k] !== p.depois[k] && (
              <p key={k}>
                {nomes[k]} · {p.antes[k] ?? "—"} → {p.depois[k]}
              </p>
            ),
        )}
        <p>{t("Ao confirmar, você salva a alteração na ficha em seu nome.")}</p>
      </div>
    );
  }
  if (p.tipo === "operacao_ia") return <ResumoDaOperacao p={p} conferido={conferido} />;
  if (p.tipo === "apoio_inbox") {
    const e = p.efeito;
    return (
      <div className="space-y-1 break-words">
        <strong>
          {e.acao === "rascunho_inbox"
            ? t("Guardar rascunho sem enviar")
            : e.acao === "arquivo_inbox"
              ? t("Guardar arquivo sem enviar")
              : e.acao === "anotar_caso"
                ? t("Registrar nota no caso")
                : t("Resolver caso sem responder")}
        </strong>
        <p>
          {p.pessoa} · {p.canal} · {p.id.slice(0, 8)}
        </p>
        {e.acao === "rascunho_inbox" ? (
          <p className="whitespace-pre-wrap">{e.texto}</p>
        ) : e.acao === "arquivo_inbox" ? (
          <p>
            {t("O arquivo vai para o armazenamento privado da conversa. A IA não lê o conteúdo.")}
          </p>
        ) : (
          <>
            <p>{e.titulo}</p>
            <p className="whitespace-pre-wrap">{e.nota}</p>
            {e.acao === "resolver_caso" && !conferido && (
              <p>{t("A resolução é definitiva. Nenhuma resposta será enviada ao cliente.")}</p>
            )}
          </>
        )}
      </div>
    );
  }
  if (p.tipo === "registro_comercial")
    return <ResumoDoRegistro efeito={p.efeito} conferido={conferido} />;
  if (p.tipo === "editar_tarefa") return <ResumoEdicaoTarefa passo={p} />;
  if (p.tipo === "configuracao_ia") return <ResumoConfiguracaoIA passo={p} />;
  if (p.tipo === "alteracao_amigo") {
    const titulo = {
      cadastrar_paciente: t("Cadastrar paciente e vincular ao contato"),
      vincular_paciente: t("Vincular paciente existente ao contato"),
      alterar_paciente: t("Alterar nome do paciente"),
      confirmar_consulta: t("Confirmar presença na consulta"),
      remarcar_consulta: t("Remarcar consulta"),
      cancelar_consulta: t("Cancelar consulta"),
    }[p.acao];
    return (
      <div className="space-y-1 break-words">
        <strong>{titulo} · Amigo</strong>
        <p>
          {t("Contato")} · {p.responsavel}
        </p>
        <p>
          {t("Paciente")} · {p.paciente}
          {p.novoNome && " → " + p.novoNome}
        </p>
        {p.consulta && (
          <>
            <p>
              {p.consulta.profissional} · {p.consulta.local}
            </p>
            <p>
              {new Date(p.consulta.inicio).toLocaleString(tag, {
                timeZone: p.fuso,
                dateStyle: "short",
                timeStyle: "short",
              })}{" "}
              ({p.fuso})
            </p>
          </>
        )}
        {p.vaga && (
          <p>
            → {p.vaga.selecao.data.split("-").reverse().join("/")} · {p.vaga.hora} ({p.fuso})
          </p>
        )}
        {p.acao === "cadastrar_paciente" && (
          <p>{t("O cadastro usa o telefone da ficha do contato.")}</p>
        )}
        <p>
          {conferido
            ? t("Alteração conferida no Amigo.")
            : t("Confirme apenas se o paciente autorizou esta alteração no Amigo.")}
        </p>
      </div>
    );
  }
  if (p.tipo === "reserva_clinica") {
    const v = p.vaga;
    return (
      <div className="space-y-1 break-words">
        <strong>
          {t("Reserva na clínica")} · {v.selecao.provedor === "amigo" ? "Amigo" : "Feegow"}
        </strong>
        <p>
          {t("Paciente")} · {p.paciente}
        </p>
        <p>
          {t("Contato")} · {p.responsavel}
        </p>
        <p>
          {v.profissional} · {v.procedimento}
          {v.especialidade && " · " + v.especialidade}
        </p>
        <p>
          {t("Unidade")} {v.unidade} · {v.local}
        </p>
        <p>
          {v.selecao.data.split("-").reverse().join("/")} · {v.hora} ({v.fuso})
        </p>
        {v.valor !== null && (
          <p>
            {t("Particular")} ·{" "}
            {(v.valor / 100).toLocaleString(tag, { style: "currency", currency: "BRL" })}
          </p>
        )}
        <p>
          {conferido
            ? t("Reserva conferida pelo comprovante da clínica.")
            : t(
                "Confirme apenas se o paciente autorizou esse horário. A confirmação envia a reserva à clínica.",
              )}
        </p>
      </div>
    );
  }
  if (p.tipo === "meta_mensal") {
    const formatar = (n: number) =>
      p.moeda
        ? new Intl.NumberFormat(tag, { style: "currency", currency: p.moeda }).format(n / 100)
        : n.toLocaleString(tag);
    return (
      <div>
        <strong>
          {t("Meta de vendas")} · {p.mes}
        </strong>
        <p>{p.destino.escopo === "funil" ? t("Funil") + " · " + p.destino.nome : t("Empresa")}</p>
        <p>{p.moeda ? t("Valor vendido") : t("Vendas ganhas")}</p>
        <p>
          {p.anterior ? formatar(p.anterior.alvo) : t("Sem meta")} → {formatar(p.alvo)}
        </p>
      </div>
    );
  }
  if (p.tipo === "editar_setor") {
    const anterior = p.alteracao.campo === "nome" ? p.nome : p.descricao;
    return (
      <div>
        <strong>
          {t("Setor da equipe")} · {p.nome}
        </strong>
        <p>{t(p.alteracao.campo === "nome" ? "Nome" : "Descrição")}</p>
        <p>
          {anterior ?? t("Sem descrição")} → {p.alteracao.valor ?? t("Sem descrição")}
        </p>
      </div>
    );
  }
  if (p.tipo === "responsavel_do_tipo")
    return (
      <div>
        <strong>
          {t("Responsável padrão")} · {p.nome}
        </strong>
        <p>
          {p.anterior ?? t("Sem responsável")} → {p.novo}
        </p>
      </div>
    );
  if (p.tipo === "configurar_atendimento") {
    const e = p.efeito;
    if ("canal" in e)
      return (
        <div className="wrap-anywhere">
          <strong>{e.canal}</strong>
          <p>
            {e.acao === "incluir_excecao"
              ? t("Ignorar este trecho para a pausa da IA")
              : t("Remover esta exceção de pausa")}
          </p>
          <blockquote className="whitespace-pre-wrap">{e.trecho}</blockquote>
          <p>{t("A regra vale até quando uma pessoa digita o trecho no aparelho.")}</p>
          <p>
            {t("Exceções após a mudança")} · {e.quantidade}
          </p>
        </div>
      );
    return (
      <div className="wrap-anywhere">
        <strong>{e.titulo}</strong>
        <p>
          {e.acao === "criar_resposta"
            ? t("Criar resposta rápida sem enviar")
            : t("Editar resposta rápida sem enviar")}{" "}
          · {e.escopo === "equipe" ? t("Toda a equipe") : t("Só para mim")}
        </p>
        {e.acao === "editar_resposta" && e.texto !== null && (
          <p className="whitespace-pre-wrap line-through">{e.anterior}</p>
        )}
        {e.texto !== null && <blockquote className="whitespace-pre-wrap">{e.texto}</blockquote>}
        {e.atalho && (
          <p>
            {t("Atalho")} · {e.atalho}
          </p>
        )}
        {e.barra !== null && (
          <p>{e.barra ? t("Mostrar na barra da Inbox") : t("Ocultar da barra da Inbox")}</p>
        )}
      </div>
    );
  }
  if (p.tipo === "operacao_revisada") {
    const e = p.efeito;
    if ("destino" in e)
      return (
        <div>
          <strong>{e.nome}</strong>
          <p>
            {e.anterior
              ? t("Trocar destino da entrada pausada")
              : t("Criar entrada de contatos pausada")}
          </p>
          {e.anterior && (
            <p>
              {t("Destino anterior")} · {e.anterior.nome_funil} → {e.anterior.nome_etapa}
            </p>
          )}
          <p>
            {t("Destino da captação")} · {e.destino.funil.nome} → {e.destino.etapa.nome}
          </p>
          <p>
            {t("A ativação exige outra confirmação. Os negócios existentes permanecem onde estão.")}
          </p>
          {e.anterior?.autoriza_ia && (
            <p>{t("Esta entrada autoriza a IA a atender novos contatos.")}</p>
          )}
        </div>
      );
    if (e.acao === "estado_entrada")
      return (
        <div>
          <strong>{e.nome}</strong>
          <p>
            {e.ativa
              ? t("Reativar a entrada de contatos agora")
              : t("Pausar o recebimento de novos contatos agora")}
          </p>
          {e.ativa && e.autoriza_ia && (
            <p>{t("Esta entrada autoriza a IA a atender novos contatos.")}</p>
          )}
        </div>
      );
    const dinheiro = (valor: number | null) =>
      valor === null
        ? "—"
        : e.moeda +
          " " +
          (valor / 100).toLocaleString(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const dia = (d: string | null) =>
      d ? new Date(d + "T00:00:00Z").toLocaleDateString(tag, { timeZone: "UTC" }) : "—";
    return (
      <div>
        <strong>
          {e.antes.titulo} · {e.pessoa}
        </strong>
        {e.antes.titulo !== e.depois.titulo && (
          <p>
            {t("Novo título")} · {e.depois.titulo}
          </p>
        )}
        {e.antes.valor !== e.depois.valor && (
          <p>
            {t("Valor do negócio")} · {dinheiro(e.antes.valor)} → {dinheiro(e.depois.valor)}
          </p>
        )}
        {e.antes.fechamento !== e.depois.fechamento && (
          <p>
            {t("Fechamento previsto")} · {dia(e.antes.fechamento)} → {dia(e.depois.fechamento)}
          </p>
        )}
      </div>
    );
  }
  if (p.tipo === "etapa_do_funil") {
    const q = p.pedido;
    return (
      <div>
        <strong>{q.funil}</strong>
        <p>
          {q.acao === "criar_etapa"
            ? t("Criar etapa") + " · " + q.novo
            : q.acao === "renomear_etapa"
              ? q.atual + " → " + q.novo
              : t("Arquivar etapa vazia") + " · " + q.atual}
        </p>
      </div>
    );
  }
  if (p.tipo === "versao_do_agente")
    return (
      <div className="break-words">
        <strong>
          {p.pedido.acao === "publicar_agente"
            ? t("Publicar versão")
            : t("Restaurar e publicar uma cópia")}{" "}
          · {p.pedido.agente}
        </strong>
        <p>
          {p.anterior === null ? t("Sem versão publicada") : "v" + p.anterior} → v{p.pedido.numero}
        </p>
        <p>
          {p.pausado ? t("Agente pausado") : t("A mudança pode afetar os próximos atendimentos.")}
        </p>
        <p>
          {p.modelo} · {p.ferramentas.length} {t("ferramentas")}
        </p>
        <a className="underline" href={"/app/ai/agents/" + p.id} target="_blank" rel="noreferrer">
          {t("Conferir instruções e canais antes de publicar")}
        </a>
      </div>
    );
  if (p.tipo === "responsavel_do_negocio")
    return (
      <div>
        <strong>
          {t("Responsável pelo negócio")} · {p.titulo}
        </strong>
        <p>
          {p.pessoa} · {p.id.slice(0, 8)}
        </p>
        <p>
          {p.anterior?.nome ?? t("Sem responsável")} → {p.nome}
        </p>
        {p.diagnostico && (
          <>
            <p>
              {p.diagnostico.nome} · {new Date(p.diagnostico.em).toLocaleString(tag)}
            </p>
            <p>
              {t(
                "A tarefa foi pulada por falta de responsável. Confira a regra na próxima entrada na etapa.",
              )}
            </p>
          </>
        )}
        <p>{t("A atribuição não move o negócio nem repete a automação anterior.")}</p>
      </div>
    );
  if (p.tipo === "desfecho")
    return (
      <div>
        <strong>
          {p.efeito.acao === "encerrar_caso"
            ? t("Encerrar caso sem responder")
            : p.efeito.acao === "encerrar_conversa"
              ? t("Encerrar conversa sem pesquisa")
              : t("Reabrir conversa")}{" "}
          · {p.pessoa}
        </strong>
        <p>
          {p.canal} · {p.id.slice(0, 8)}
        </p>
        {p.efeito.acao === "encerrar_caso" ? (
          <>
            <p>
              {p.efeito.titulo} · {p.efeito.caso.slice(0, 8)}
            </p>
            <p>
              {t("Nota interna")} · {p.efeito.nota}
            </p>
            <p>
              {t("O encerramento do caso é definitivo. A conversa e o negócio ficam como estão.")}
            </p>
          </>
        ) : (
          <p>{t("Apenas a conversa muda. Casos e negócios mantêm a situação atual.")}</p>
        )}
      </div>
    );
  if (p.tipo === "compromisso") {
    const horario = (valor: string) =>
      new Date(valor).toLocaleString(tag, { timeZone: p.fuso, timeZoneName: "short" });
    return (
      <div>
        <strong>
          {
            {
              remarcar: t("Remarcar compromisso"),
              cancelar: t("Cancelar compromisso"),
              confirmar: t("Confirmar compromisso"),
              compareceu: t("Registrar presença"),
              faltou: t("Registrar falta"),
            }[p.alteracao.acao]
          }{" "}
          · {p.titulo}
        </strong>
        <p>
          {t("Responsável")} · {p.responsavel}
        </p>
        <p>
          {horario(p.inicio)} — {horario(p.fim)}
        </p>
        <p>{t("Os avisos e as automações da Agenda continuam valendo.")}</p>
        {p.tipo === "compromisso" &&
          (p.alteracao.acao === "remarcar" ? (
            <p>
              {t("Novo horário")} · {horario(p.alteracao.inicio)} — {horario(p.alteracao.fim)}
            </p>
          ) : (
            p.alteracao.acao === "cancelar" && (
              <p>
                {t("Motivo")} · {p.alteracao.motivo}
              </p>
            )
          ))}
      </div>
    );
  }
  if (p.tipo === "selecao_prospeccao")
    return (
      <div>
        <strong>
          {p.selecionar ? t("Selecionar empresa") : t("Desmarcar empresa")} · {p.empresa}
        </strong>
        <p>{p.lista}</p>
      </div>
    );
  if (p.tipo === "acao_campanha") return <ResumoAcaoCampanha passo={p} />;
  if (p.tipo === "cadastro_comercial") return <ResumoComercial passo={p} />;
  if (p.tipo === "setor_da_conversa")
    return (
      <div>
        <strong>
          {t("Setor de atendimento")} · {p.pessoa}
        </strong>
        <p>
          {p.setorAnterior || t("Sem setor")} → {p.nomeSetor}
        </p>
        <p>
          {p.dono || p.aposRepasse
            ? t("O responsável continua na conversa.")
            : t("A fila poderá distribuir a conversa a um atendente.")}
        </p>
      </div>
    );
  if (p.tipo === "nota_interna")
    return (
      <div>
        <strong>
          {t("Nota interna")} · {p.pessoa}
        </strong>
        <p>{p.texto}</p>
      </div>
    );
  if (p.tipo === "repasse")
    return (
      <div>
        <strong>
          {t("Encaminhar atendimento")} · {p.pessoa}
        </strong>
        <p>
          {p.donoAnterior || (p.dono ? t("Atendente") : t("Sem responsável"))} → {p.atendente}
        </p>
        <p>{t("O atendimento passa para uma pessoa.")}</p>
        {p.numero && (
          <p>
            {t("Número de destino")} · {p.nomeNumero || p.atendente}
          </p>
        )}
        {p.negocio && (
          <p>
            {p.negocio === "acompanha"
              ? t("O negócio acompanha o atendente.")
              : t("O negócio conserva seu responsável.")}
          </p>
        )}
      </div>
    );
  if (p.tipo === "tratamento")
    return (
      <div>
        <strong>
          {p.campo === "phone_number"
            ? t("Telefone")
            : p.campo === "email"
              ? t("E-mail")
              : t("Nome de preferência")}{" "}
          · {p.contato.nome}
        </strong>
        <p>
          {p.antes === p.depois
            ? t("Já consta na ficha")
            : `${p.antes || (p.campo ? t("Não informado") : t("Sem nome de preferência"))} →`}{" "}
          {p.depois}
        </p>
      </div>
    );
  if (p.tipo === "ficha")
    return (
      <>
        <strong>
          {p.versao ? t("Usar contato existente") : t("Cadastrar contato")} · {p.nome}
        </strong>
        {(p.email || p.telefone) && (
          <p className="break-words">{[p.email, p.telefone].filter(Boolean).join(" · ")}</p>
        )}
        <p>
          {p.versao
            ? t("A ficha será mantida como está.")
            : t("Sem abrir conversa nem enviar mensagem.")}
        </p>
      </>
    );
  if (p.tipo === "negocio")
    return (
      <>
        <strong>
          {p.origem
            ? t("Mover negócio")
            : p.existente
              ? t("Usar negócio aberto")
              : t("Criar negócio para mim")}{" "}
          · {p.contato.nome}
        </strong>
        <p>
          {p.titulo} · {p.funil.nome} → {p.origem && <>{p.origem.nome} → </>}
          {p.etapa.nome}
        </p>
        {p.responsavel !== undefined && (
          <p>
            {p.responsavel === null ? (
              t("Negócio sem responsável")
            ) : (
              <>
                {t("Responsável pelo negócio")} · {p.responsavel.nome ?? t("Você")}
              </>
            )}
          </p>
        )}
      </>
    );
  return (
    <>
      <strong>
        {p.responsavel
          ? t("Tarefa para a equipe") + " · " + p.responsavel.nome
          : t("Criar ou conferir tarefa para mim")}{" "}
        · {p.contato.nome}
        {p.para_vendedor && <> · {t("Responsável atual do negócio")}</>}
      </strong>
      <p>
        {p.titulo} ·{" "}
        {new Date(p.prazo).toLocaleString(tag, { timeZone: fuso, timeZoneName: "short" })}
        {p.negocio !== null && (
          <>
            {" "}
            · {t("Negócio do passo")} {p.negocio + 1}
          </>
        )}
      </p>
    </>
  );
}

export function destinoDoCatalogo(p: Passo, id: string) {
  if (p.tipo === "meta_mensal") return "/app/settings/metas";
  if (p.tipo === "configurar_atendimento")
    return "canal" in p.efeito ? "/app/connections" : "/app/templates";
  if (p.tipo === "operacao_revisada")
    return p.efeito.acao !== "editar_negocio" ? "/app/webhooks" : "/app/leads/" + p.id;
  if (p.tipo === "etapa_do_funil") return "/app/kanban";
  if (p.tipo === "agente" || p.tipo === "versao_do_agente") return "/app/ai/agents/" + p.id;
  if (p.tipo === "retomada") return "/app/ai/followups/enrollments/" + p.id;
  if (p.tipo === "publicacao" || p.tipo === "espera" || p.tipo === "usar_fluxo")
    return "/app/ai/followups/" + p.id;
  if (p.tipo === "vinculo_da_regra" || p.tipo === "etiqueta_da_regra" || p.tipo === "regra")
    return "/app/webhooks/automacoes/" + p.id;
  if (p.tipo === "rascunho") return destino(p);

  return p.tipo === "configuracao_ia"
    ? p.pedido.tipo === "memoria"
      ? telasDaConfiguracao.memoria
      : telasDaConfiguracao[p.pedido.tipo] + "/" + p.id
    : p.tipo === "operacao_ia"
      ? destinoOperacao(p)
      : p.tipo === "apoio_inbox"
        ? "caso" in p.efeito
          ? "/app/ai/cases"
          : "/app/inbox?id=" + p.id + (p.efeito.acao === "rascunho_inbox" ? "&rascunho=" + id : "")
        : p.tipo === "registro_comercial"
          ? telaDoRegistro(p.efeito)
          : p.tipo === "alteracao_amigo"
            ? "/app/integrations/amigo"
            : p.tipo === "reserva_clinica"
              ? "/app/integrations/" + p.vaga.selecao.provedor
              : p.tipo === "editar_setor"
                ? "/app/team?aba=atendimento"
                : p.tipo === "responsavel_do_tipo"
                  ? "/app/settings/tenant/agenda"
                  : p.tipo === "sugerir_campo"
                    ? "/app/leads/" + p.negocio
                    : p.tipo === "diagnostico_comercial"
                      ? "/app/contacts/" + p.id
                      : p.tipo === "editar_tarefa"
                        ? "/app/tasks"
                        : p.tipo === "responsavel_do_negocio"
                          ? "/app/leads/" + p.id
                          : p.tipo === "desfecho"
                            ? p.efeito.acao === "encerrar_caso"
                              ? "/app/ai/cases?caso=" + p.efeito.caso
                              : "/app/inbox?id=" + p.id
                            : p.tipo === "compromisso"
                              ? "/app/agenda"
                              : p.tipo === "selecao_prospeccao"
                                ? "/app/prospecting"
                                : p.tipo === "acao_campanha"
                                  ? "/app/campaigns/" + p.id
                                  : p.tipo === "cadastro_comercial"
                                    ? destinoComercial(p)
                                    : p.tipo === "setor_da_conversa" ||
                                        p.tipo === "repasse" ||
                                        p.tipo === "nota_interna"
                                      ? "/app/inbox?id=" + p.id
                                      : p.tipo === "ficha"
                                        ? "/app/contacts/" + p.id
                                        : p.tipo === "tratamento"
                                          ? "/app/contacts/" + p.contato.id
                                          : p.tipo === "negocio"
                                            ? "/app/leads/" + id
                                            : "/app/tasks";
}
