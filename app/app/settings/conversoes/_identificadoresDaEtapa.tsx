"use client";

/**
 * QUAIS dados do contato cada etapa manda na conversão (#5391, fatia 5).
 *
 * O bloco fica dentro do cartão da etapa, na tela de Conversões — é ali que a
 * pessoa já decide se a etapa envia, qual evento e (no Google) para qual conta.
 * A escolha é por etapa porque a regra é por etapa: a etapa de orçamento pode
 * querer e-mail e a de agendamento só o telefone.
 *
 * ─── O que a tela promete, e o que ela NÃO faz ──────────────────────────────
 *
 * * O que já sai hoje vem MARCADO. Nada muda até alguém marcar mais: o texto do
 *   estado inicial diz isso com todas as letras, porque a diferença entre "não
 *   escolhi" e "escolhi o padrão" não existe no envio (as duas mandam o payload
 *   de hoje) — e quem abre a tela não pode achar que desligou algo.
 * * "Exigir" só existe para o que está marcado em "Enviar". A caixa nasce
 *   travada e desmarcada no dado que a etapa não manda; exigir o que não vai é
 *   a regra impossível (o evento nunca sai), e a tela não oferece esse caminho.
 * * Desmarcar um dado exigido tira o mesmo dado do mínimo, na mesma ação.
 * * A tela só oferece o que o TRANSPORTE manda (ver
 *   `lib/conversoes/escolha-dos-identificadores.ts`). `fbc`/`fbp`/`db` não
 *   aparecem no Google porque não existem lá; `fn`/`ln` também não, porque o
 *   `userIdentifiers` do Google carrega um campo por identidade e não tem nome.
 *
 * Ela NÃO faz hash, não decide consentimento e não monta payload: isso é do
 * transporte (fatia 2). Aqui só se escolhe.
 */
import {
  alternarEnviado,
  alternarExigido,
  ehEscolhaDeHoje,
  identificadoresOferecidos,
  podeSerExigido,
  type EscolhaDosIdentificadores,
  type MotivoDeEscolhaInvalida,
} from "@/lib/conversoes/escolha-dos-identificadores";
import {
  rotuloDoIdentificador,
  type PlataformaDeConversao,
} from "@/lib/conversoes/identificadores-da-conversao";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * A frase de cada recusa. Mora aqui, e não no módulo puro, porque é texto de
 * tela: cada motivo tem `t()` com a chave LITERAL — é o que mantém o espanhol
 * completo e o que o guarda de i18n cobra. A ação da pessoa muda com o motivo,
 * e a frase também.
 */
export function mensagemDaEscolha(motivo: MotivoDeEscolhaInvalida, idioma: Idioma): string {
  const t = (texto: string) => traduzir(texto, idioma);
  switch (motivo) {
    case "nenhum_dado":
      return t("Marque ao menos um dado do contato para esta etapa enviar.");
    case "exigido_fora_do_envio":
      return t(
        "Um dado exigido não está entre os que esta etapa envia. Marque-o em Enviar ou desmarque em Exigir.",
      );
    case "dado_nao_enviado":
      return t(
        "Esta integração ainda não envia um dos dados escolhidos para esta plataforma. Desmarque-o para poder salvar.",
      );
  }
}

export function EscolhaDosDadosDaEtapa({
  plataforma,
  escolha,
  onChange,
  idioma,
  idBase,
  pausada = false,
}: {
  plataforma: PlataformaDeConversao;
  escolha: EscolhaDosIdentificadores;
  onChange: (escolha: EscolhaDosIdentificadores) => void;
  idioma: Idioma;
  /** Prefixo dos `data-testid` e dos `id` do DOM: um por etapa (ou por regra). */
  idBase: string;
  /** A etapa está sem envio: a escolha fica guardada e vale quando ligar. */
  pausada?: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const opcoes = identificadoresOferecidos(plataforma);

  return (
    <section className="mt-4 rounded-md border p-4" data-testid={`dados-${idBase}`}>
      <p className="text-sm font-medium">{t("Dados do contato enviados nesta etapa")}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t(
          "Marque o que vai junto do evento. O que já sai hoje vem marcado, e nada muda até você marcar mais.",
        )}
      </p>

      {ehEscolhaDeHoje(plataforma, escolha) && (
        <p
          className="mt-2 rounded-sm bg-muted/60 p-2 text-xs text-muted-foreground"
          data-testid={`hoje-${idBase}`}
        >
          {plataforma === "meta"
            ? t(
                "Esta etapa está como hoje: envia o telefone do contato e os cookies do clique que o lead já traz. Nenhum dado é obrigatório, então o evento continua saindo como sempre saiu.",
              )
            : t(
                "Esta etapa está como hoje: pede o telefone do contato, que só sai quando a conexão do Google está com o envio de telefone ligado. Nenhum dado é obrigatório, então a conversão continua saindo como sempre saiu.",
              )}
        </p>
      )}

      {pausada && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            "A etapa está pausada: a escolha fica guardada e passa a valer quando você ligar o envio.",
          )}
        </p>
      )}

      <div className="mt-3 hidden grid-cols-[1fr_4rem_4rem] items-center gap-2 text-xs text-muted-foreground sm:grid">
        <span />
        <span className="text-center">{t("Enviar")}</span>
        <span className="text-center">{t("Exigir")}</span>
      </div>

      <ul className="flex flex-col">
        {opcoes.map((opcao) => {
          const envia = escolha.enviados.includes(opcao.valor);
          const exige = escolha.exigidos.includes(opcao.valor);
          // Exigência já gravada de dado travado continua desmarcável.
          const semFonte = !exige && !podeSerExigido(opcao.valor);
          const rotulo = t(rotuloDoIdentificador(plataforma, opcao.valor));
          return (
            <li
              key={opcao.valor}
              className="grid grid-cols-2 items-center gap-x-2 gap-y-1 rounded-sm px-1 py-1 odd:bg-muted/40 sm:grid-cols-[1fr_4rem_4rem] sm:gap-y-2"
              data-testid={`dado-${idBase}-${opcao.valor}`}
            >
              <label
                htmlFor={`enviar-${idBase}-${opcao.valor}`}
                className="col-span-2 text-sm break-words sm:col-span-1 sm:truncate"
                title={rotulo}
              >
                {rotulo}
              </label>
              {/* Abaixo de sm cada caixa traz o próprio rótulo; de sm em diante o label
                  vira `contents` e a caixa volta a ser célula da grade. */}
              <label className="flex items-center gap-2 text-xs text-muted-foreground sm:contents">
                <input
                  id={`enviar-${idBase}-${opcao.valor}`}
                  type="checkbox"
                  className="size-4 shrink-0 sm:mx-auto"
                  checked={envia}
                  aria-label={`${t("Enviar")}: ${rotulo}`}
                  data-testid={`enviar-${idBase}-${opcao.valor}`}
                  onChange={(evento) =>
                    onChange(alternarEnviado(escolha, opcao.valor, evento.target.checked))
                  }
                />
                <span className="sm:hidden">{t("Enviar")}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-muted-foreground sm:contents">
                <input
                  id={`exigir-${idBase}-${opcao.valor}`}
                  type="checkbox"
                  className="size-4 shrink-0 sm:mx-auto"
                  checked={exige}
                  disabled={!envia || semFonte}
                  aria-label={`${t("Exigir")}: ${rotulo}`}
                  data-testid={`exigir-${idBase}-${opcao.valor}`}
                  title={
                    semFonte
                      ? t(
                          "O CRM ainda não sabe o país do contato; exigir este dado faria todas as conversões desta etapa saírem puladas.",
                        )
                      : envia
                        ? undefined
                        : t("Marque Enviar para poder exigir este dado.")
                  }
                  onChange={(evento) =>
                    onChange(alternarExigido(escolha, opcao.valor, evento.target.checked))
                  }
                />
                <span className="sm:hidden">{t("Exigir")}</span>
              </label>
            </li>
          );
        })}
      </ul>

      <p className="mt-2 text-xs text-muted-foreground">
        {t(
          "Sem nada em Exigir, o evento sai mesmo quando falta um dado — se o contato não tem e-mail, o telefone vai sozinho.",
        )}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {plataforma === "meta"
          ? t("O IP e o navegador só vão quando o clique do anúncio os trouxe.")
          : t(
              "Nome, cidade, IP e navegador ainda não são enviados ao Google por esta integração: lá, cada identidade leva um dado só.",
            )}
      </p>
    </section>
  );
}
