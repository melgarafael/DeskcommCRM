import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { ROLE_RANK } from "@/lib/auth/types";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { createClient } from "@/lib/supabase/server";
import { dataNoFuso, fusoDoRelatorio, janelaDoRelatorio } from "@/lib/relatorios/janela";
import { lerMetasDoMes } from "@/lib/metrics/metas-do-mes";
import { lerTelaTv } from "@/lib/tv/ler-tela-tv";
import { podeLerTelaTv } from "@/lib/tv/resumo-tela-tv";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

import { AbrirModoTv } from "./_components/AbrirModoTv";
import { MetricsClient } from "./_components/MetricsClient";
import { ModoTvDoDesempenho } from "./_components/ModoTvDoDesempenho";
import { PrazosDoFunil } from "./_components/PrazosDoFunil";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Desempenho" };

/**
 * DESEMPENHO — e, em `?modo=tv`, o MODO TV da mesma tela (#6429, decisão A').
 *
 * A tela de TV não é mais uma página própria (`/app/tv` foi removida): é um
 * modo desta tela, em tela cheia, com os MESMOS números do painel «Meta do
 * mês» (a meta por loja vem de `lerMetasDoMes` + `projetarFimDaJanela`; ranking
 * e «Hoje» de `lerTelaTv`). Quem pode entrar no modo TV são os papeis humanos
 * de leitura — inclusive «Somente leitura», que não tem acesso ao Desempenho
 * normal mas abre a TV pela URL `/app/metrics?modo=tv`. A gerência chega nele
 * pelo link «Abrir modo TV» no cabeçalho do Desempenho (para quem lê a tela).
 */
export default async function MetricsPage({
  searchParams,
}: {
  searchParams?: Promise<{ modo?: string | string[]; funil?: string | string[] }>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  const parametros = searchParams ? await searchParams : undefined;
  const modo = Array.isArray(parametros?.modo) ? parametros?.modo[0] : parametros?.modo;
  const funilPedido = Array.isArray(parametros?.funil) ? parametros?.funil[0] : parametros?.funil;

  if (modo === "tv") {
    if (!activeOrg) redirect("/app");
    if (!podeLerTelaTv(activeOrg.role)) redirect("/403");

    const agora = new Date();
    const fuso = fusoDoRelatorio(activeOrg.timezone);
    const dia = dataNoFuso(agora, fuso);
    const mes = dia.slice(0, 7);
    const periodo = `${mes}-01`;
    const [anoTexto, mesTexto] = mes.split("-");
    const ultimoDia = new Date(Date.UTC(Number(anoTexto), Number(mesTexto), 0)).getUTCDate();
    // Janela do MÊS INTEIRO no fuso da organização: é a mesma que o painel
    // «Meta do mês» usa no navegador (mês local), e é o que `projetarFimDaJanela`
    // precisa para projetar até o fim do mês.
    const janela = janelaDoRelatorio(periodo, `${mes}-${String(ultimoDia).padStart(2, "0")}`, fuso);
    const db = await createClient();

    const [metas, tela] = await Promise.all([
      lerMetasDoMes({
        supabase: db,
        orgId: activeOrg.orgId,
        de: janela.from,
        ate: janela.to,
        periodo,
        agora,
        nomeDaOrganizacao: activeOrg.name,
      }),
      lerTelaTv({
        db,
        orgId: activeOrg.orgId,
        role: activeOrg.role,
        fuso: activeOrg.timezone,
        moeda: activeOrg.currency,
        agora,
        nomesDaEquipe: (ids) => nomesDosAtendentes(activeOrg.orgId, ids),
      }),
    ]);

    if (!metas.ok) throw new Error(`modo-tv: metas: ${metas.mensagem}`);
    if (!tela.ok) {
      if (tela.motivo === "sem_permissao") redirect("/403");
      throw new Error(`modo-tv: leitura falhou${tela.mensagem ? ` (${tela.mensagem})` : ""}`);
    }

    return (
      <ModoTvDoDesempenho
        papel={activeOrg.role}
        lojas={metas.lojas}
        tela={tela.tela}
      />
    );
  }

  const canRead = !!activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent;
  // spec 13 §6.1: agent vê as próprias (RLS); a comparação por atendente é manager+.
  const canCompare = !!activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  // Os funis do seletor de recorte dos ganhos (#4918) — lidos AQUI, com o
  // client de sessão, pelo mesmo motivo do Kanban: `GET /api/v1/pipelines`
  // exige manager+ e esta tela é aberta a qualquer papel. `is_archived` NÃO
  // corta a lista: ganho de funil arquivado continua sendo ganho do período, e
  // esconder o funil esconderia justamente o número que se quer explicar.
  const supabase = await createClient();
  const { data: funisDaOrg } = canRead && activeOrg
    ? await supabase
        .from("crm_pipelines")
        .select("id, name")
        .eq("organization_id", activeOrg.orgId)
        .order("position")
    : { data: [] };
  const funis = (funisDaOrg ?? []) as Array<{ id: string; name: string }>;

  return (
    <div className="flex h-full flex-col gap-6 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Desempenho")}</h1>
          <p className="text-sm text-muted-foreground">
            {canCompare
              ? t("Atrito, funil e desempenho por atendente.")
              : t("Atrito, seu funil e seu desempenho.")}
          </p>
        </div>
        {canRead && <AbrirModoTv />}
      </header>

      {canRead ? (
        <>
          <Suspense fallback={null}>
            <PrazosDoFunil
              organizationId={activeOrg.orgId}
              funilPedido={funilPedido}
              idioma={idioma}
            />
          </Suspense>
          <MetricsClient
            canCompare={canCompare}
            currentUserId={user.id}
            fuso={fusoUtilizavel(activeOrg.timezone)}
            funis={funis}
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("Você não tem permissão para consultar as métricas de desempenho.")}
        </p>
      )}
    </div>
  );
}
