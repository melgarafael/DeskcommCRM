"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { InterruptorDeVista } from "@/components/inbox/InterruptorDeVista";
import { useVista } from "@/components/inbox/vista-context";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  diasSemContato,
  porCair,
  quemRespondeu,
  tarefasDeHoje,
  type ConversaDoDia,
  type TarefaDoDia,
} from "@/lib/mi-dia/listas";

type Foco = "todo" | "hoy" | "respondieron" | "caer";

/** As conversas da pessoa, em aberto: a base de "respondieron" e de "por caer". */
function useMinhasConversas() {
  return useQuery({
    queryKey: ["mi-dia", "conversas"],
    queryFn: async () => {
      const r = await apiClient.get<{ data: ConversaDoDia[] }>(
        "/api/v1/conversations?assigned_to=me&status=open,pending,claimed&limit=50",
      );
      return r.data;
    },
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

function useMinhasTarefas() {
  return useQuery({
    queryKey: ["mi-dia", "tarefas"],
    queryFn: async () => {
      const res = await fetch("/api/v1/tasks?assigned_to=me&aberto=true");
      if (!res.ok) throw new Error("tarefas");
      const json = (await res.json()) as { data: { tasks: TarefaDoDia[] } };
      return json.data.tasks;
    },
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

function Cartao({
  titulo,
  detalhe,
  href,
  acao,
  principal = true,
}: {
  titulo: string;
  detalhe: string;
  href: string;
  acao: string;
  principal?: boolean;
}) {
  return (
    <li className="flex items-center gap-3 rounded-xl bg-surface-elevated p-3.5">
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{titulo}</p>
        <p className="truncate text-sm text-muted-foreground">{detalhe}</p>
      </div>
      <Button asChild variant={principal ? "default" : "outline"} className="min-h-11 shrink-0 px-4">
        <Link href={href}>{acao}</Link>
      </Button>
    </li>
  );
}

function Seccion({ id, titulo, vacio, children }: { id: string; titulo: string; vacio: string; children: React.ReactNode[] }) {
  return (
    <section aria-labelledby={`mi-dia-${id}`} data-testid={`mi-dia-${id}`} className="flex min-w-0 flex-col gap-2">
      <h2 id={`mi-dia-${id}`} className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
        {titulo}
      </h2>
      {children.length > 0 ? (
        <ul className="flex flex-col gap-2">{children}</ul>
      ) : (
        <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">{vacio}</p>
      )}
    </section>
  );
}

export function MiDiaClient() {
  const t = useT();
  const { vista } = useVista();
  const [foco, setFoco] = useState<Foco>("todo");
  const tareas = useMinhasTarefas();
  const conversas = useMinhasConversas();
  const agora = useMemo(() => new Date(), [tareas.dataUpdatedAt, conversas.dataUpdatedAt]);

  const hoy = useMemo(() => tarefasDeHoje(tareas.data ?? [], agora), [tareas.data, agora]);
  const respondieron = useMemo(() => quemRespondeu(conversas.data ?? []), [conversas.data]);
  const caer = useMemo(() => porCair(conversas.data ?? [], agora), [conversas.data, agora]);
  const completa = vista === "completa";

  const abas: Array<{ id: Foco; rotulo: string }> = [
    { id: "todo", rotulo: t("Tudo") },
    { id: "hoy", rotulo: `${t("Hoje")} ${hoy.length}` },
    { id: "respondieron", rotulo: `${t("Responderam")} ${respondieron.length}` },
    ...(completa ? [{ id: "caer" as const, rotulo: `${t("Por cair")} ${caer.length}` }] : []),
  ];
  // Mudou para a vista simples com "Por cair" escolhido: volta para Tudo.
  const focoVisivel: Foco = foco === "caer" && !completa ? "todo" : foco;
  const mostra = (f: Foco) => focoVisivel === "todo" || focoVisivel === f;

  return (
    <div className="vista-legivel mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-5 p-4 md:p-8">
      <header className="flex min-w-0 flex-col gap-1">
        <h1 className="text-[clamp(1.75rem,5vw,2.25rem)] font-extrabold tracking-tight">{t("Meu dia")}</h1>
        <p className="text-base text-muted-foreground">
          {hoy.length} {t("compromissos")} · {respondieron.length} {t("responderam")}
          {completa ? ` · ${caer.length} ${t("por cair")}` : ""}
        </p>
      </header>

      <div className="flex min-w-0 flex-col gap-2">
        <InterruptorDeVista />
        <Tabs value={focoVisivel} onValueChange={(v) => setFoco(v as Foco)} className="min-w-0">
          <TabsList aria-label={t("Seções de Meu dia")}>
            {abas.map((a) => (
              <TabsTrigger key={a.id} value={a.id}>
                {a.rotulo}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {(tareas.isError || conversas.isError) && (
        <p role="alert" className="rounded-xl border border-border p-3 text-sm">
          {t("Não foi possível carregar tudo. Tente de novo em instantes.")}
        </p>
      )}

      {/* Uma coluna no celular em pé; duas quando há largura (celular deitado, tablet, tela grande). */}
      <div className="grid min-w-0 gap-6 [@media(orientation:landscape)_and_(max-height:600px)]:grid-cols-2 lg:grid-cols-2">
        {mostra("hoy") && (
          <Seccion id="hoy" titulo={t("Hoje")} vacio={t("Nada combinado para hoje.")}>
            {hoy.map((tarefa) => (
              <Cartao
                key={tarefa.id}
                titulo={tarefa.title}
                detalhe={tarefa.due_date ? new Date(tarefa.due_date).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : ""}
                href={tarefa.contact_id ? `/app/contacts/${tarefa.contact_id}` : "/app/tasks"}
                acao={tarefa.contact_id ? t("Abrir") : t("Ver tarefa")}
              />
            ))}
          </Seccion>
        )}
        {mostra("respondieron") && (
          <Seccion id="respondieron" titulo={t("Responderam")} vacio={t("Ninguém esperando resposta sua.")}>
            {respondieron.map((c) => (
              <Cartao
                key={c.id}
                titulo={nomeDoContato({ name: c.contacts?.name, display_name: c.contacts?.display_name }) ?? t("Sem nome")}
                detalhe={c.last_message_preview ?? ""}
                href={`/app/inbox?id=${c.id}`}
                acao={t("Responder")}
              />
            ))}
          </Seccion>
        )}
        {completa && mostra("caer") && (
          <Seccion id="caer" titulo={t("Por cair")} vacio={t("Nenhuma conversa esfriando.")}>
            {caer.map((c) => (
              <Cartao
                key={c.id}
                titulo={nomeDoContato({ name: c.contacts?.name, display_name: c.contacts?.display_name }) ?? t("Sem nome")}
                detalhe={`${t("Sem contato há")} ${diasSemContato(c, agora)} ${t("dias")}`}
                href={`/app/inbox?id=${c.id}`}
                acao={t("Escrever")}
                principal={false}
              />
            ))}
          </Seccion>
        )}
      </div>
    </div>
  );
}
