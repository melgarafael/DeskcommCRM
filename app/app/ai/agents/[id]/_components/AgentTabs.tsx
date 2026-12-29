"use client";
/**
 * Tabs do detalhe de agent. Wave 12 (S-13.12) entrega Test, Runs e History.
 */
import * as React from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { AgentForm, type ChannelSessionLite } from "./AgentForm";
import type { CoberturaPorFunil } from "./FunisDoAgente";
import type { MaterialDoAcervo } from "./BasesDoAgente";
import type { SkillDisponivel } from "@/lib/ai/skills/skills-do-agente";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";
import { TestPanel } from "./TestPanel";
import { RunsTable } from "./RunsTable";
import { UsoDasCapacidades } from "./UsoDasCapacidades";
import { VersionHistory } from "./VersionHistory";
import { ProposalsPanel } from "./ProposalsPanel";
import type { AgentRow } from "@/hooks/ai/useAgent";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import type { CredentialRow } from "@/hooks/ai/useCredentials";

interface Props {
  /** Funis da org, para a marcação de escopo do agente (spec 17 passo 3). */
  funis?: FunilDaResposta[];
  /** Funis ARQUIVADOS que as versões da tela citam (#6594) — ver `AgentForm`. */
  funisArquivadosMarcados?: FunilDaResposta[];
  /** Fluxos de follow-up que as versões da tela citam — ver `AgentForm`. */
  fluxosCitados?: Array<{ id: string; name: string }>;
  /** A leitura dos itens citados falhou — ver `AgentForm`. */
  citadosIncompletos?: boolean;
  cobertura?: CoberturaPorFunil;
  /**
   * Funil de entrada por número (#4921) — ver `AgentForm`. Obrigatório aqui (a
   * página é a única que monta as abas): esquecer de passá-lo apagaria em
   * silêncio o aviso do funil de entrada por número (#4940).
   */
  funilDeEntradaPorNumero: Record<string, string | null>;
  /** Números dos roteadores ativos que levam conversa a este agente (#4940). */
  numerosDoRoteador: string[];
  /** O acervo da organização, para a seção "o que ele consulta" (0181). */
  materiais?: MaterialDoAcervo[];
  /** As skills da organização, para a seção "quais skills ele usa" (9107). */
  skills?: SkillDisponivel[];
  agent: AgentRow;
  draft: AgentVersionRow | null;
  published: AgentVersionRow | null;
  /** De onde o formulário se hidrata — ver `lib/ai/agents/versoes-da-tela.ts`. */
  base?: AgentVersionRow | null;
  /** Rascunho anterior à publicada: existe, mas não abre nem publica. */
  draftObsoleto?: AgentVersionRow | null;
  /** A impressão do conteúdo de `draft` — ver `AgentForm`. */
  impressaoDoRascunho?: string | null;
  versions: AgentVersionRow[];
  credentials: CredentialRow[];
  /** Provedores cuja chave veio na instalação — ver `AgentForm`. */
  provedoresDaInstalacao?: string[];
  /** Os provedores que a instalação oferece — ver `AgentForm`. */
  provedoresOferecidos?: readonly string[];
  /** Ninguém transcreve as notas de voz desta organização — ver `AgentForm`. */
  semOuvirAudio?: boolean;
  /** `settings.llm` da organização: decide o modo em que o editor abre — ver `AgentForm`. */
  provedorPadrao?: string;
  modeloPadrao?: string;
  channelSessions: ChannelSessionLite[];
  routerMembership?: { routerId: string; routerName: string; channelSessionId: string; channelStatus: string | null } | null;
  readOnly?: boolean;
  organizationTimezone?: string;
  /** Módulo opcional `mcp_por_agente` ligado — ver `AgentForm`. */
  mcpPorAgente?: boolean;
  /** O gatilho da compaction do motor — ver `AgentForm`. */
  gatilhoDaCompaction?: number;
}

export function AgentTabs(props: Props) {
  const t = useT();
  const [tab, setTab] = React.useState<
    "configuration" | "test" | "capacidades" | "desempenho"
  >("configuration");
  const hasVersion = !!(props.draft || props.published);

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as typeof tab)}
      className="flex flex-col gap-4"
    >
      <TabsList>
        <TabsTrigger value="configuration">{t("Configuração")}</TabsTrigger>
        <TabsTrigger value="test" disabled={!hasVersion}>
          {t("Teste")}
        </TabsTrigger>
        <TabsTrigger value="capacidades">{t("Capacidades")}</TabsTrigger>
        <TabsTrigger value="desempenho">{t("Desempenho")}</TabsTrigger>
      </TabsList>

      <TabsContent value="configuration" className="m-0">
        <AgentForm
          mode="edit"
          agent={props.agent}
          draft={props.draft}
          published={props.published}
          base={props.base}
          draftObsoleto={props.draftObsoleto}
          impressaoDoRascunho={props.impressaoDoRascunho}
          credentials={props.credentials}
          provedoresDaInstalacao={props.provedoresDaInstalacao}
          provedoresOferecidos={props.provedoresOferecidos}
          semOuvirAudio={props.semOuvirAudio}
          provedorPadrao={props.provedorPadrao}
          modeloPadrao={props.modeloPadrao}
          channelSessions={props.channelSessions}
          funis={props.funis}
          funisArquivadosMarcados={props.funisArquivadosMarcados}
          fluxosCitados={props.fluxosCitados}
          citadosIncompletos={props.citadosIncompletos}
          cobertura={props.cobertura}
          funilDeEntradaPorNumero={props.funilDeEntradaPorNumero}
          numerosDoRoteador={props.numerosDoRoteador}
          materiais={props.materiais}
          skills={props.skills}
          routerMembership={props.routerMembership}
          readOnly={props.readOnly}
          organizationTimezone={props.organizationTimezone}
          mcpPorAgente={props.mcpPorAgente}
          gatilhoDaCompaction={props.gatilhoDaCompaction}
        />
      </TabsContent>

      <TabsContent value="test" className="m-0">
        <TestPanel
          agent={props.agent}
          draft={props.draft}
          published={props.published}
          readOnly={props.readOnly}
          channelSessions={props.channelSessions}
        />
      </TabsContent>

      <TabsContent value="capacidades" className="m-0">
        <UsoDasCapacidades agentId={props.agent.id} active={tab === "capacidades"} />
      </TabsContent>

      <TabsContent value="desempenho" className="m-0 space-y-4">
        <section className="space-y-2" aria-label={t("Execuções")}>
          <h3 className="text-sm font-semibold">{t("Execuções")}</h3>
          <RunsTable agentId={props.agent.id} active={tab === "desempenho"} />
        </section>
        <section className="space-y-2" aria-label={t("Histórico de versões")}>
          <h3 className="text-sm font-semibold">{t("Histórico de versões")}</h3>
          <VersionHistory agentId={props.agent.id} versions={props.versions} readOnly={props.readOnly} />
        </section>
        <section className="space-y-2" aria-label={t("Propostas")}>
          <h3 className="text-sm font-semibold">{t("Propostas")}</h3>
          <ProposalsPanel agentId={props.agent.id} active={tab === "desempenho"} readOnly={props.readOnly} />
        </section>
      </TabsContent>
    </Tabs>
  );
}
