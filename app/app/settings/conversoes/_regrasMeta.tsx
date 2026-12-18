"use client";

/**
 * O que cada etapa do funil informa à Meta (migration 0524).
 *
 * Uma linha por etapa ABERTA de cada funil: ligada, ela manda o evento padrão
 * escolhido quando um negócio entra ali. Ganho é a compra (cartão da conexão,
 * logo acima) e perda não é conversão — por isso nenhuma das duas aparece aqui.
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { salvarRegrasDeConversaoMeta } from "@/app/actions/settings/salvarRegrasDeConversaoMeta";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  erroDaEscolha,
  escolhaInicial,
  paraPayload,
  type EscolhaDosIdentificadores,
} from "@/lib/conversoes/escolha-dos-identificadores";
import {
  EVENTOS_DA_META,
  EVENTOS_DA_PAGINA,
  EVENTOS_DE_ETAPA_NO_CANAL,
  ehEventoDaPagina,
  eventoDaEtapaTemSaida,
  eventoRecomendadoParaMeta,
  rotuloDoEventoDaMeta,
  type EventoDaMeta,
  type EventoDaPagina,
  type RegraDeConversaoMeta,
} from "@/lib/conversoes/regras-meta";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { EscolhaDosDadosDaEtapa, mensagemDaEscolha } from "./_identificadoresDaEtapa";
import type { EtapaAberta } from "./_regrasGoogle";

interface Rascunho {
  enabled: boolean;
  metaEvent: EventoDaMeta;
  /** Evento opcional desta etapa apenas para quem veio pela página do anúncio (#5190). */
  metaEventDaPagina: EventoDaPagina | null;
  /**
   * Quais dados do contato esta etapa manda (#5391) e qual é o mínimo para o
   * evento sair. Nasce do que está gravado — sem regra, do padrão da
   * plataforma, que é o payload de hoje.
   */
  escolha: EscolhaDosIdentificadores;
}

const ERRO_EM_PORTUGUES: Record<string, string> = {
  validation_failed: "Escolha um evento da lista para cada etapa ligada.",
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar estas regras.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
  etapa_invalida: "Uma das etapas não existe mais ou foi fechada. Atualize a página.",
  erro_ao_gravar: "Não consegui gravar agora. Tente de novo em instantes.",
};

export function RegrasDeConversaoMeta({
  etapas,
  regras,
  idioma,
  conexaoDireta,
}: {
  etapas: EtapaAberta[];
  regras: RegraDeConversaoMeta[];
  idioma: Idioma;
  /**
   * A organização tem linha de conexão direta com a Meta. Sem ela, o único
   * caminho do evento é o canal da conversa — e é isso que decide o aviso de
   * `eventoDaEtapaTemSaida`.
   */
  conexaoDireta: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const inicial = useMemo(() => {
    const porEtapa = new Map(regras.map((r) => [r.stageId, r]));
    return Object.fromEntries(
      etapas.map((e) => {
        const r = porEtapa.get(e.id);
        const rascunho: Rascunho = r
          ? {
              enabled: r.enabled,
              metaEvent: r.metaEvent,
              metaEventDaPagina: r.metaEventDaPagina,
              escolha: escolhaInicial("meta", r),
            }
          : {
              enabled: false,
              metaEvent: eventoRecomendadoParaMeta(e.nome, conexaoDireta) ?? "LeadSubmitted",
              metaEventDaPagina: null,
              escolha: escolhaInicial("meta", null),
            };
        return [e.id, rascunho];
      }),
    ) as Record<string, Rascunho>;
  }, [etapas, regras, conexaoDireta]);

  const [rascunhos, setRascunhos] = useState(inicial);
  const ligadas = etapas.filter((e) => rascunhos[e.id]?.enabled).length;

  function mudar(id: string, parcial: Partial<Rascunho>) {
    setRascunhos((atual) => ({ ...atual, [id]: { ...atual[id]!, ...parcial } }));
  }

  function usarRecomendado() {
    setRascunhos((atual) => {
      const novo = { ...atual };
      for (const e of etapas) {
        const sugestao = eventoRecomendadoParaMeta(e.nome, conexaoDireta);
        if (!sugestao) continue;
        novo[e.id] = { ...novo[e.id]!, enabled: true, metaEvent: sugestao };
      }
      return novo;
    });
    toast.message(t("Etapas recomendadas ligadas. Confira e salve."));
  }

  function salvar() {
    // A escolha inválida não vira payload: exigir o que a etapa não envia é a
    // regra impossível, e a action a recusaria com um erro de API na cara de
    // quem só marcou duas caixas. O aviso fica na etapa, no lugar do erro.
    for (const e of etapas) {
      const motivo = erroDaEscolha("meta", rascunhos[e.id]!.escolha);
      if (motivo) {
        toast.error(mensagemDaEscolha(motivo, idioma));
        return;
      }
    }
    startTransition(async () => {
      const resultado = await salvarRegrasDeConversaoMeta(
        etapas.map((e) => {
          const r = rascunhos[e.id]!;
          return {
            stage_id: e.id,
            enabled: r.enabled,
            meta_event: r.metaEvent,
            meta_event_da_pagina: r.metaEventDaPagina,
            ...paraPayload("meta", r.escolha),
          };
        }),
      );
      if (resultado.ok) {
        toast.success(t("Regras salvas."));
        router.refresh();
        return;
      }
      toast.error(t(ERRO_EM_PORTUGUES[resultado.error] ?? "Não consegui salvar agora."));
    });
  }

  if (etapas.length === 0) {
    return (
      <Card className="p-6 text-sm text-muted-foreground">
        {t("Crie um funil com etapas para escolher o que cada etapa informa à Meta.")}
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-4 p-6" data-testid="regras-meta-por-etapa">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="font-medium">{t("O que cada etapa do funil informa à Meta")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "Além da venda, a Meta pode saber de quem recebeu orçamento ou agendou. Cada etapa ligada envia o seu evento uma vez por negócio, quando ele entra ali, e o anúncio aprende antes de a venda fechar.",
            )}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground" data-testid="etapas-meta-enviando">
            {ligadas} {t("de")} {etapas.length} {t("etapas enviando")}
          </span>
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-11 max-w-full whitespace-normal lg:min-h-9"
            onClick={usarRecomendado}
          >
            {t("Usar o recomendado")}
          </Button>
        </div>
      </div>

      <ul className="flex flex-col gap-3">
        {etapas.map((e) => {
          const r = rascunhos[e.id]!;
          const motivo = erroDaEscolha("meta", r.escolha);
          const erroDosDados = motivo ? mensagemDaEscolha(motivo, idioma) : null;
          return (
            <li key={e.id} className="rounded-md border p-4" data-testid={`regra-meta-${e.id}`}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{e.nome}</p>
                  <p className="text-xs text-muted-foreground">
                    {e.funil}
                    {" · "}
                    {r.enabled ? t(rotuloDoEventoDaMeta(r.metaEvent)) : t("não envia evento")}
                  </p>
                </div>
                <Switch
                  aria-label={t("Enviar evento à Meta nesta etapa")}
                  checked={r.enabled}
                  onCheckedChange={(v) => mudar(e.id, { enabled: v })}
                />
              </div>

              {r.enabled && (
                <div className="mt-4 flex flex-col gap-2 md:max-w-sm">
                  <Label htmlFor={`evento-meta-${e.id}`}>{t("Evento enviado à Meta")}</Label>
                  <select
                    id={`evento-meta-${e.id}`}
                    className="rounded-md border bg-background p-2 text-sm"
                    value={r.metaEvent}
                    onChange={(ev) => mudar(e.id, { metaEvent: ev.target.value as EventoDaMeta })}
                  >
                    {EVENTOS_DA_META.map((ev) => (
                      <option key={ev.valor} value={ev.valor}>
                        {t(ev.rotulo)} ({ev.valor})
                      </option>
                    ))}
                  </select>
                  {r.metaEvent === "LeadSubmitted" && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      {t(
                        "Leads de anúncio Click-to-WhatsApp elegíveis já informam o nascimento. Esta regra informa separadamente a entrada nesta etapa.",
                      )}
                    </p>
                  )}

                  <div className="mt-2 flex flex-col gap-2">
                    <Label htmlFor={`evento-meta-pagina-${e.id}`}>
                      {t("Para quem veio pela página do anúncio")}
                    </Label>
                    <select
                      id={`evento-meta-pagina-${e.id}`}
                      className="rounded-md border bg-background p-2 text-sm"
                      value={r.metaEventDaPagina ?? ""}
                      onChange={(ev) =>
                        mudar(e.id, {
                          metaEventDaPagina: ehEventoDaPagina(ev.target.value)
                            ? ev.target.value
                            : null,
                        })
                      }
                    >
                      <option value="">{t("O mesmo evento")}</option>
                      {EVENTOS_DA_PAGINA.map((ev) => (
                        <option key={ev.valor} value={ev.valor}>
                          {ev.valor}
                        </option>
                      ))}
                    </select>
                    {r.metaEventDaPagina !== null && (
                      <p
                        data-testid={`aviso-evento-pagina-${e.id}`}
                        className="text-xs text-amber-700 dark:text-amber-300"
                      >
                        {t(
                          "Em etapas mais adiante do funil, este evento acontece menos vezes e mais longe do clique no anúncio, e a campanha aprende mais devagar. Quem veio pelo clique-para-WhatsApp continua recebendo o evento escolhido acima.",
                        )}{" "}
                        {/* Auditoria do P3 (achado 1): "veio pela página" é a origem do
                            PRIMEIRO contato com o anúncio — a mesma que o CRM já usa nos
                            envios à Meta, em todo evento de etapa e na venda. Quem chegou
                            primeiro pela página e depois clicou no WhatsApp segue
                            recebendo `Lead`. */}
                        {t(
                          "Vale a origem do primeiro contato do cliente com o anúncio, mesmo que ele volte depois por outro caminho.",
                        )}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* #5391: quais dados a etapa manda, e qual é o mínimo para o
                  evento sair. A escolha mora na regra da etapa, não na regra
                  da plataforma: cada etapa tem o seu público e o seu clique. */}
              <EscolhaDosDadosDaEtapa
                plataforma="meta"
                escolha={r.escolha}
                onChange={(escolha) => mudar(e.id, { escolha })}
                idioma={idioma}
                idBase={`meta-${e.id}`}
                pausada={!r.enabled}
              />
              {erroDosDados && (
                <p
                  role="alert"
                  data-testid={`aviso-dados-meta-${e.id}`}
                  className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm"
                >
                  {erroDosDados}
                </p>
              )}

              {/*
                #2457: o aviso sai NO ATO da escolha, e não dias depois, no
                Histórico. A lista é `EVENTOS_DE_ETAPA_NO_CANAL` — a mesma que o
                envio e o texto da pendência usam —, então a tela nunca oferece
                um evento que o envio recusa nem se cala sobre um que ele aceita.
                A compra não entra: não é opção de etapa.
              */}
              {r.enabled && !eventoDaEtapaTemSaida(r.metaEvent, conexaoDireta) && (
                <p
                  role="alert"
                  data-testid={`aviso-evento-fora-do-canal-${e.id}`}
                  className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
                >
                  {t(
                    "Este evento não sai pelo canal da conversa. Para esta etapa, escolha um destes",
                  )}
                  {" — "}
                  {EVENTOS_DE_ETAPA_NO_CANAL.map((evento) => t(rotuloDoEventoDaMeta(evento))).join(
                    ", ",
                  )}
                  {" — "}
                  {t("ou configure a conexão direta da Meta no formulário acima.")}
                </p>
              )}

              {/*
                #5190: o evento da página é uma segunda escolha, e o aviso de
                "sem saída" dela faz a MESMA pergunta (`eventoDaEtapaTemSaida`).
                `Lead` não está na lista do canal; sem conexão direta, quem o
                escolhe só descobriria no Histórico, dias depois. O texto é
                próprio porque o conserto é outro: aqui não há "escolha um
                destes", há voltar ao mesmo evento ou ligar a conexão direta.
                Auditorias do P3: voltar ao mesmo evento só vale para os PRÓXIMOS
                movimentos — o registro que já ficou parado guarda o evento com que
                nasceu e DEPENDE da conexão direta. Com ela ligada, o botão
                "Verificar ou tentar novamente" pede uma nova tentativa; ele não é
                o único gatilho (o mesmo negócio entrar de novo na etapa também
                tenta outra vez), e por isso o texto não diz "só sai depois do
                botão". O texto diz o que é verdade, para a pessoa não achar que
                trocar a escolha destrava o que já está no Histórico.
              */}
              {r.enabled &&
                r.metaEventDaPagina !== null &&
                !eventoDaEtapaTemSaida(r.metaEventDaPagina, conexaoDireta) && (
                  <p
                    role="alert"
                    data-testid={`aviso-evento-pagina-fora-do-canal-${e.id}`}
                    className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
                  >
                    {t(
                      "O evento escolhido para quem veio pela página do anúncio não sai pelo canal da conversa. Voltar esta escolha para “O mesmo evento” vale só para os próximos movimentos. O que já ficou parado com este evento depende da conexão direta da Meta, configurada no formulário acima; com ela ligada, use o botão “Verificar ou tentar novamente”, no Histórico de envios, para pedir uma nova tentativa.",
                    )}
                  </p>
                )}
            </li>
          );
        })}
      </ul>

      <p className="text-xs text-muted-foreground">
        {t(
          "Os eventos só saem quando o negócio muda de etapa — pela equipe, pela IA ou por automação — e só para quem veio de anúncio da Meta. Saem sem valor: o valor vai na compra. Movimentos anteriores a ligar a regra não são enviados.",
        )}
      </p>
      <div>
        <Button type="button" onClick={salvar} disabled={isPending}>
          {isPending ? t("Salvando...") : t("Salvar regras")}
        </Button>
      </div>
    </Card>
  );
}
