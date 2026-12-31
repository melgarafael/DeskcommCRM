"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useInicio } from "@/hooks/trabalhadores/consultas";
import type { InicioDosTrabalhadores, Pendencia } from "@/lib/trabalhadores/respostas";

import { enderecoDaEntrega } from "./DetalheDaTarefa";
import { dataHora } from "./formatos";
import { Aviso, Casca, Consulta, Lista, Progresso, Secao, useFormato, useMotivo, useTitulo } from "./pecas";
import { PrimeiroUso } from "./PrimeiroUso";
import { ENTREGA, PROGRAMA, SITUACAO_DA_CONTA, TOM_DA_CONTA } from "./rotulos";

const MUDOU_A_VISITA = "trabalhadores:visita";
const chaveDaVisita = (org: string) => `trabalhadores:ultima-revisao:${org}`;

/** Navegador sem armazenamento (janela privada restrita) só perde o "desde a última revisão". */
function lerVisita(org: string): string | null {
  try {
    return window.localStorage.getItem(chaveDaVisita(org));
  } catch {
    return null;
  }
}
function gravarVisita(org: string) {
  try {
    window.localStorage.setItem(chaveDaVisita(org), new Date().toISOString());
  } catch {
    return;
  }
  window.dispatchEvent(new Event(MUDOU_A_VISITA));
}
function escutar(avisar: () => void) {
  window.addEventListener(MUDOU_A_VISITA, avisar);
  return () => window.removeEventListener(MUDOU_A_VISITA, avisar);
}

export function Inicio() {
  const { activeOrg } = useAuth();
  const { t } = useFormato();
  const org = activeOrg?.orgId ?? "";
  const desde = useSyncExternalStore(
    escutar,
    () => lerVisita(org),
    () => null,
  );
  const consulta = useInicio(desde);
  return (
    <Casca aba="/app/trabalhadores">
      <Consulta consulta={consulta}>
        {(d) =>
          d.primeiro_uso.tarefa ? (
            <DiaADia dados={d} aoRevisar={() => gravarVisita(org)} />
          ) : (
            <>
              <PrimeiroUso passos={d.primeiro_uso} />
              <PrecisaDeVoce itens={d.precisa_de_voce} />
            </>
          )
        }
      </Consulta>
      {/* O item do menu tomou o lugar de Casos: a fila de quem atende precisa de uma porta aqui. */}
      <Link href="/app/ai/cases" className="self-start text-sm underline underline-offset-4">
        {t("Ver os casos que a IA passou para a sua equipe")}
      </Link>
    </Casca>
  );
}

function DiaADia({ dados: d, aoRevisar }: { dados: InicioDosTrabalhadores; aoRevisar: () => void }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  return (
    <>
      <Executor executores={d.executores} />
      <PrecisaDeVoce itens={d.precisa_de_voce} />
      <Secao
        titulo={t("Trabalhando agora")}
        acao={
          d.na_fila > 0 ? (
            <span className="text-sm text-text-muted">
              {t("{n} na fila").replace("{n}", d.na_fila.toLocaleString(tag))}
            </span>
          ) : null
        }
      >
        {d.trabalhando_agora.length === 0 ? (
          <Card className="p-5 text-sm text-text-muted">
            {t("Ninguém está trabalhando agora.")}{" "}
            {d.proxima_rotina
              ? t("Próxima rotina: {nome}, {data}.")
                  .replace("{nome}", titulo(d.proxima_rotina.titulo))
                  .replace("{data}", dataHora(d.proxima_rotina.em, tag, fuso))
              : d.na_fila === 0
                ? t("Peça algo em “Nova tarefa” ou crie uma rotina.")
                : null}
          </Card>
        ) : (
          <Lista>
            {d.trabalhando_agora.map((x) => (
              <li key={x.id} className="space-y-3 px-5 py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1 basis-60 text-sm">
                    <p className="font-medium [overflow-wrap:anywhere]">{titulo(x.titulo)}</p>
                    <p className="text-text-muted">
                      {[
                        x.trabalhador?.nome,
                        x.iniciada_em
                          ? t("começou em {data}").replace("{data}", dataHora(x.iniciada_em, tag, fuso))
                          : null,
                        x.lidas !== null && x.a_ler
                          ? t("leu {a} de {b} conversas")
                              .replace("{a}", x.lidas.toLocaleString(tag))
                              .replace("{b}", x.a_ler.toLocaleString(tag))
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/app/trabalhadores/tarefas/${x.id}`}>{t("Acompanhar")}</Link>
                  </Button>
                </div>
                {x.lidas !== null && x.a_ler ? (
                  <Progresso feito={x.lidas} total={x.a_ler} rotulo={t("Conversas lidas")} />
                ) : null}
              </li>
            ))}
          </Lista>
        )}
      </Secao>
      <Secao titulo={t("Entregas")}>
        {d.entregas.length === 0 ? (
          <p className="text-sm text-text-muted">{t("Nenhuma entrega ainda. O resultado de cada tarefa aparece aqui.")}</p>
        ) : (
          <Lista>
            {d.entregas.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1 basis-60 text-sm">
                  <Link
                    href={enderecoDaEntrega(e)}
                    className="font-medium [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden"
                  >
                    {titulo(e.titulo)}
                  </Link>
                  <p className="text-text-muted">
                    {[e.trabalhador?.nome, dataHora(e.criada_em, tag, fuso)].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <Badge variant="neutral">{t(ENTREGA[e.tipo])}</Badge>
              </li>
            ))}
          </Lista>
        )}
      </Secao>
      <Mudancas mudancas={d.mudancas} aoRevisar={aoRevisar} />
    </>
  );
}

function PrecisaDeVoce({ itens }: { itens: Pendencia[] }) {
  const { t } = useFormato();
  return (
    <Secao titulo={t("Precisa de você")}>
      {itens.length === 0 ? (
        <p className="text-sm text-text-muted">{t("Nada espera por você agora.")}</p>
      ) : (
        <Lista>
          {itens.map((p) => (
            <LinhaDePendencia key={`${p.tipo}-${p.id}`} pendencia={p} />
          ))}
        </Lista>
      )}
    </Secao>
  );
}

function LinhaDePendencia({ pendencia: p }: { pendencia: Pendencia }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  const motivo = useMotivo();
  const administra = useAuth().activeOrg?.role === "admin";
  const semAcesso = p.tipo === "conta" && !administra;
  const { chamada, detalhe, href, acao } =
    p.tipo === "pergunta"
      ? {
          chamada: t("Um trabalhador fez uma pergunta"),
          detalhe: p.texto ?? titulo(p.titulo),
          href: `/app/trabalhadores/tarefas/${p.tarefa_id}`,
          acao: t("Responder"),
        }
      : p.tipo === "proposta"
        ? {
            chamada: t("Uma mudança espera sua decisão"),
            detalhe:
              p.papel_para_aprovar === "admin"
                ? `${titulo(p.titulo)} · ${t("Só um administrador pode aprovar.")}`
                : titulo(p.titulo),
            href: `/app/trabalhadores/propostas/${p.id}`,
            acao: t("Ver o antes e o depois"),
          }
        : p.tipo === "sem_confirmacao"
          ? {
              chamada: t("Mudança sem confirmação"),
              detalhe: titulo(p.titulo),
              href: `/app/trabalhadores/propostas/${p.id}`,
              acao: t("Abrir e conferir"),
            }
        : p.tipo === "contribuicao"
          ? {
              chamada: t("Abrir a tarefa e preparar a contribuição"),
              detalhe: titulo(p.titulo),
              href: `/app/trabalhadores/tarefas/${p.tarefa_id}`,
              acao: t("Ver a tarefa"),
            }
        : p.tipo === "tarefa_falhou"
          ? {
              chamada: t("Uma tarefa não foi concluída"),
              detalhe: `${titulo(p.titulo)} · ${motivo(p.motivo)}`,
              href: `/app/trabalhadores/tarefas/${p.tarefa_id}`,
              acao: t("Ver a tarefa"),
            }
          : p.tipo === "rotina_pausada"
            ? {
                chamada: t("Uma rotina foi pausada sozinha"),
                detalhe: `${titulo(p.titulo)} · ${motivo(p.motivo)}`,
                href: "/app/trabalhadores/rotinas",
                acao: t("Ver a rotina"),
              }
            : {
                chamada: t("A conta conectada precisa de atenção"),
                detalhe: [
                  t(PROGRAMA[p.programa]),
                  t(SITUACAO_DA_CONTA[p.situacao]),
                  p.valida_ate ? t("vale até {data}").replace("{data}", dataHora(p.valida_ate, tag, fuso)) : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
                href: "/app/settings/trabalhadores",
                acao: t("Ver a conta"),
              };
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-4">
      <div className="min-w-0 flex-1 basis-60 text-sm">
        <p className="font-medium">{chamada}</p>
        <p className="line-clamp-3 text-text-muted [overflow-wrap:anywhere]">{detalhe}</p>
        {semAcesso ? <p>{t("Só um administrador muda isso. Peça a quem administra a empresa.")}</p> : null}
      </div>
      {semAcesso ? null : (
        <Button asChild size="sm" variant="outline">
          <Link href={href}>{acao}</Link>
        </Button>
      )}
    </li>
  );
}

/** Um servidor que parou de responder precisa aparecer antes de qualquer lista. */
function Executor({ executores }: { executores: InicioDosTrabalhadores["executores"] }) {
  const { t, tag, fuso } = useFormato();
  const administra = useAuth().activeOrg?.role === "admin";
  if (executores.length === 0 || executores.every((e) => !e.respondendo)) {
    const visto = executores.map((e) => e.visto_em).filter((v): v is string => v !== null).sort().at(-1);
    return (
      <Aviso
        tom="erro"
        titulo={t("O programa que executa as tarefas não está respondendo.")}
        acao={
          administra ? (
            <Button asChild variant="outline">
              <Link href="/app/settings/trabalhadores">{t("Ver o que fazer")}</Link>
            </Button>
          ) : null
        }
      >
        {visto ? `${t("Último sinal")}: ${dataHora(visto, tag, fuso)}. ` : null}
        {t("O que está na fila espera até 7 dias. O atendimento aos clientes continua normal.")}
        {administra ? null : <p>{t("Só um administrador muda isso. Peça a quem administra a empresa.")}</p>}
      </Aviso>
    );
  }
  return (
    <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm" aria-label={t("Programas que executam as tarefas")}>
      {executores.map((e) => (
        <li key={`${e.programa}-${e.modalidade}`} className="flex items-center gap-2">
          <span>{t(PROGRAMA[e.programa])}</span>
          {!e.respondendo ? (
            <Badge variant="error">{t("Não responde")}</Badge>
          ) : e.conta && e.conta !== "conectada" ? (
            <Badge variant={TOM_DA_CONTA[e.conta]}>{t(SITUACAO_DA_CONTA[e.conta])}</Badge>
          ) : e.saudavel ? (
            <Badge variant="success">{t("Pronto")}</Badge>
          ) : (
            <Badge variant="warning">{t("Com problema")}</Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

const MUDANCA: Record<InicioDosTrabalhadores["mudancas"]["itens"][number]["tipo"], string> = {
  tarefa_concluida: "Tarefa concluída",
  tarefa_falhou: "Tarefa não concluída",
  proposta_aplicada: "Mudança aplicada",
  proposta_revertida: "Mudança desfeita",
  resultado_medido: "Resultado medido",
  resultado_piorou: "Resultado pede a sua atenção",
};
const ONDE: Record<keyof typeof MUDANCA, string> = {
  tarefa_concluida: "/app/trabalhadores/tarefas/",
  tarefa_falhou: "/app/trabalhadores/tarefas/",
  proposta_aplicada: "/app/trabalhadores/propostas/",
  proposta_revertida: "/app/trabalhadores/propostas/",
  resultado_medido: "/app/trabalhadores/resultados?tarefa=",
  resultado_piorou: "/app/trabalhadores/resultados?tarefa=",
};

function Mudancas({ mudancas: m, aoRevisar }: { mudancas: InicioDosTrabalhadores["mudancas"]; aoRevisar: () => void }) {
  const { t, tag, fuso } = useFormato();
  const titulo = useTitulo();
  return (
    <Secao
      titulo={t("O que mudou desde a última revisão")}
      acao={
        <Button size="sm" variant="outline" onClick={aoRevisar}>
          {t("Já revisei")}
        </Button>
      }
    >
      <p className="text-sm text-text-muted">
        {m.desde
          ? t("Desde {data}.").replace("{data}", dataHora(m.desde, tag, fuso))
          : t("Toque em “Já revisei” e, da próxima vez, aparece aqui só o que for novo.")}
      </p>
      {m.itens.length > 0 ? (
        <Lista>
          {m.itens.map((i) => (
            <li key={`${i.tipo}-${i.ref_id}`} className="flex flex-wrap items-baseline gap-x-3 px-5 py-3 text-sm">
              <span className="text-text-muted">{t(MUDANCA[i.tipo])}</span>
              <Link href={`${ONDE[i.tipo]}${i.ref_id}`} className="min-w-0 flex-1 basis-60 hover:underline">
                {titulo(i.titulo)}
              </Link>
              <span className="text-xs text-text-muted">{dataHora(i.em, tag, fuso)}</span>
            </li>
          ))}
        </Lista>
      ) : m.desde ? (
        <p className="text-sm">{t("Nada mudou.")}</p>
      ) : null}
    </Secao>
  );
}
