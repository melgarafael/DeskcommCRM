"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useLiberarCaso } from "@/hooks/trabalhadores/acoes";
import { useEnsaio } from "@/hooks/trabalhadores/consultas";
import type { CasoDoEnsaio, PlacarDoEnsaio, RespostaDoEnsaio } from "@/lib/trabalhadores/respostas";

import { custo, dataHora } from "./formatos";
import { Aviso, CascaDeDetalhe, Consulta, Detalhes, Secao, useFormato, useTitulo } from "./pecas";
import { usePodeTestar } from "./PedirTeste";
import { FORA_DO_ENSAIO, SITUACAO_DO_ENSAIO, VEREDITO, porqueDoVeredito } from "./rotulos";
import { useNomeDaCapacidade } from "./ValorDeProposta";

export function Ensaio({ id }: { id: string }) {
  const { t, tag, fuso } = useFormato();
  const consulta = useEnsaio(id);
  const proposta = consulta.data?.proposta_id;
  return (
    <CascaDeDetalhe
      voltar={proposta ? `/app/trabalhadores/propostas/${proposta}` : "/app/trabalhadores/resultados"}
      rotuloDeVoltar={proposta ? t("Proposta") : t("Resultados")}
    >
      <Consulta consulta={consulta}>
        {(e) => (
          <>
            <header className="space-y-1">
              <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
                {t("Teste de {agente}").replace("{agente}", e.agente.nome ?? t("agente removido"))}
              </h1>
              <p className="text-sm text-text-muted" aria-live="polite">
                {[t(SITUACAO_DO_ENSAIO[e.situacao]), dataHora(e.criado_em, tag, fuso), `${t("Custo")}: ${custo(e.custo_microdolares, t, tag)}`].join(" · ")}
              </p>
            </header>
            <Aviso titulo={t("É só um teste: nenhuma mensagem foi enviada e nada foi alterado.")}>
              {t("Ele mostra o que acontece nas perguntas usadas, e não garante todas as conversas.")}{" "}
              {t("Cada pergunta diz quem comparou as respostas.")}
            </Aviso>
            {e.achado_fora.length > 0 ? (
              <Aviso titulo={t("Nem toda conversa do achado entrou neste teste.")}>
                <ul className="space-y-1">
                  {e.achado_fora.map((m) => (
                    <li key={m}>{t(FORA_DO_ENSAIO[m])}</li>
                  ))}
                </ul>
              </Aviso>
            ) : null}
            {e.situacao === "falhou" ? (
              <Aviso tom="erro" titulo={t("O teste não terminou. O que aparece abaixo está incompleto.")}>
                {e.casos.some((c) => c.impede)
                  ? t("Uma pergunta que não pode piorar segura a aprovação. Teste a proposta de novo ou libere a pergunta abaixo.")
                  : proposta ? t("Decida sem ele ou peça um ajuste na proposta para testar outra vez.") : null}
              </Aviso>
            ) : null}
            {e.protegidas_fora ? (
              <Aviso titulo={t("Nem toda pergunta que não pode piorar coube neste teste. Ficaram de fora: {n}.").replace("{n}", e.protegidas_fora.toLocaleString(tag))}>
                {t("As que seguravam a aprovação continuam segurando. Teste de novo depois deste, que elas entram primeiro.")}
              </Aviso>
            ) : null}
            {e.placar ? <Placar placar={e.placar} /> : null}
            <Secao titulo={t("Pergunta por pergunta")}>
              {e.casos.length === 0 ? (
                <p className="text-sm text-text-muted">{t("As respostas aparecem aqui conforme ficam prontas.")}</p>
              ) : (
                <div className="space-y-4">
                  {e.casos.map((c) => (
                    <Caso key={c.id} caso={c} ensaioId={e.id} />
                  ))}
                </div>
              )}
            </Secao>
            {proposta ? (
              <Button asChild>
                <Link href={`/app/trabalhadores/propostas/${proposta}`}>{t("Voltar para decidir")}</Link>
              </Button>
            ) : null}
          </>
        )}
      </Consulta>
    </CascaDeDetalhe>
  );
}

export function Placar({ placar: p }: { placar: PlacarDoEnsaio }) {
  const { t, tag } = useFormato();
  const n = (v: number) => v.toLocaleString(tag);
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium">
        {t("Em {total} perguntas, a versão nova foi melhor em {a}, igual em {b} e pior em {c}.")
          .replace("{total}", n(p.casos))
          .replace("{a}", n(p.melhor))
          .replace("{b}", n(p.igual))
          .replace("{c}", n(p.pior))}
      </p>
      {p.sem_veredito > 0 ? (
        <p className="text-text-muted">{t("{n} ficaram sem comparação.").replace("{n}", n(p.sem_veredito))}</p>
      ) : null}
    </div>
  );
}

function Caso({ caso: c, ensaioId }: { caso: CasoDoEnsaio; ensaioId: string }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  return (
    <Card className="space-y-4 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 basis-60 font-semibold [overflow-wrap:anywhere]">
          {titulo(c.pergunta)}
        </h3>
        {c.veredito?.resultado ? (
          <Badge
            variant={c.veredito.resultado === "melhor" ? "success" : c.veredito.resultado === "pior" ? "error" : "neutral"}
          >
            {t(VEREDITO[c.veredito.resultado])}
          </Badge>
        ) : (
          <Badge variant="neutral">{t("Sem comparação")}</Badge>
        )}
      </div>
      {c.do_achado || c.nao_pode_piorar ? (
        <div className="flex flex-wrap gap-2">
          {c.do_achado ? <Badge variant="info">{t("Conversa do achado")}</Badge> : null}
          {c.nao_pode_piorar ? <Badge variant="warning">{t("Não pode piorar")}</Badge> : null}
        </div>
      ) : null}
      {c.apagado ? (
        <p className="text-text-muted">{t("Esta conversa saiu do teste: o texto foi apagado junto com os dados do cliente.")}</p>
      ) : null}
      {c.reservado ? (
        <p className="text-xs text-text-muted">{t("Pergunta guardada: quem preparou a mudança não a conhecia.")}</p>
      ) : null}
      {c.esperado ? (
        <p>
          <span className="text-text-muted">{t("O que se espera")}: </span>
          {c.esperado}
        </p>
      ) : null}
      {c.apagado ? null : (
        <div className="grid gap-3 md:grid-cols-2">
          <Resposta rotulo={t("Hoje")} resposta={c.atual} />
          <Resposta rotulo={t("Nova")} resposta={c.candidata} destaque />
        </div>
      )}
      {c.veredito?.motivo ? <p className="text-text-muted">{t(porqueDoVeredito(c.veredito.resultado, c.veredito.motivo))}</p> : null}
      {c.julgado_por ? (
        <p className="text-xs text-text-muted">
          {c.julgado_por === "ia"
            ? t("Quem comparou foi uma IA, sem saber qual resposta era a nova. Ela pode errar: leia as duas.")
            : t("Quem comparou foi uma regra fixa do sistema, sem opinião de IA.")}
        </p>
      ) : null}
      {c.liberado ? (
        <div>
          <p>
            {(c.veredito?.resultado === "pior" ? t("Liberada por {pessoa} em {data}, mesmo tendo piorado.") : t("Liberada por {pessoa} em {data}, mesmo sem comparação."))
              .replace("{data}", dataHora(c.liberado.em, tag, fuso))
              .replace("{pessoa}", () => c.liberado?.por ?? t("pessoa que saiu da empresa"))}
          </p>
          {c.liberado.motivo ? <p className="text-text-muted [overflow-wrap:anywhere]">{c.liberado.motivo}</p> : null}
        </div>
      ) : null}
      {c.impede ? <Liberar casoId={c.id} ensaioId={ensaioId} piorou={c.veredito?.resultado === "pior"} /> : null}
    </Card>
  );
}

/** Aprovar assim mesmo é escolha de quem administra, pergunta por pergunta e com o motivo escrito. */
function Liberar({ casoId, ensaioId, piorou }: { casoId: string; ensaioId: string; piorou: boolean }) {
  const { t } = useFormato();
  const pode = usePodeTestar();
  const liberar = useLiberarCaso(ensaioId);
  const [motivo, setMotivo] = useState("");
  return (
    <Aviso tom="atencao" titulo={t("Por causa desta pergunta, a mudança não pode ser aprovada.")}>
      <p>{t("Peça um ajuste, teste de novo ou libere só esta pergunta.")}</p>
      {pode ? (
        <Detalhes titulo={t("Liberar esta pergunta")}>
          <form
            className="space-y-3"
            onSubmit={(x) => {
              x.preventDefault();
              if (motivo.trim().length >= 3) liberar.mutate({ caso_id: casoId, motivo: motivo.trim() });
            }}
          >
            <Field
              label={piorou ? t("Por que esta piora é aceitável?") : t("Por que dá para aprovar sem esta comparação?")}
              description={t("O motivo fica registrado com o seu nome. Não escreva nome, telefone nem outro dado de cliente.")}
            >
              <Textarea rows={2} maxLength={1000} value={motivo} onChange={(x) => setMotivo(x.target.value)} />
            </Field>
            <Button type="submit" size="sm" variant="outline" disabled={motivo.trim().length < 3 || liberar.isPending}>
              {t("Liberar com este motivo")}
            </Button>
          </form>
        </Detalhes>
      ) : (
        <p>{t("Só um administrador pode liberar.")}</p>
      )}
    </Aviso>
  );
}

function Resposta({ rotulo, resposta, destaque }: { rotulo: string; resposta: RespostaDoEnsaio | null; destaque?: boolean }) {
  const { t } = useFormato();
  const capacidade = useNomeDaCapacidade();
  return (
    <div className={`space-y-2 rounded-md border p-3 ${destaque ? "border-accent" : "border-border"}`}>
      <p className="text-xs font-medium text-text-muted">{rotulo}</p>
      {resposta ? (
        <>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{resposta.texto ?? (resposta.apagada ? t("A resposta foi apagada junto com os dados do cliente.") : t("Não respondeu nada."))}</p>
          {resposta.acoes.length > 0 ? (
            <div className="text-xs text-text-muted">
              <p>{t("Teria feito")}:</p>
              <ul className="list-disc pl-4">
                {resposta.acoes.map((a, i) => (
                  <li key={i}>{capacidade(a)}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-text-muted">{t("Ainda sem resposta.")}</p>
      )}
    </div>
  );
}
