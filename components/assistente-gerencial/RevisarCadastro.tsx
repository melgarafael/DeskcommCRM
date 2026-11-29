"use client";

import { useBoard } from "@/hooks/kanban/useBoard";
import { useT } from "@/hooks/i18n/useT";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";
import type { Contact } from "@/lib/types/contacts";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import type { PropostaComercial } from "@/lib/assistente-gerencial/propostas-comerciais";

interface Props {
  proposta: PropostaComercial;
  orgId: string;
  fechar: () => void;
  relatar: (texto: string, href: string) => void;
}

export function RevisarCadastro({ proposta, orgId, fechar, relatar }: Props) {
  const t = useT();
  const quadro = useBoard(proposta.tipo === "negocio" ? proposta.funil.id : null);
  const aoMudar = (aberto: boolean) => {
    if (!aberto) fechar();
  };
  if (proposta.tipo === "contato") {
    const { nome, email, telefone } = proposta.dados;
    return (
      <NewContactDialog
        open
        onOpenChange={aoMudar}
        nomeInicial={nome}
        dadosIniciais={{ email, phone_number: telefone }}
        permitirIniciarConversa={false}
        onCriado={async (contato) => {
          const r = await apiClient
            .get<{
              data: Pick<Contact, "id" | "organization_id" | "name" | "email" | "phone_number">;
            }>(`/api/v1/contacts/${contato.id}`)
            .catch(() => null);
          const ok =
            r?.data.id === contato.id &&
            r.data.organization_id === orgId &&
            r.data.name === contato.name &&
            r.data.email === contato.email &&
            r.data.phone_number === contato.phone_number;
          relatar(
            ok
              ? t("Contato conferido após salvar.") + " " + (contato.name ?? "")
              : t("Contato gravado. Confira a ficha."),
            `/app/contacts/${contato.id}`,
          );
        }}
      />
    );
  }
  if (!quadro.data || quadro.error || quadro.data.pipeline.id !== proposta.funil.id) {
    return (
      <div role="status">
        {quadro.error ? t("Não foi possível carregar o funil.") : t("Carregando…")}{" "}
        <Button variant="ghost" onClick={fechar}>
          {t("Cancelar")}
        </Button>
      </div>
    );
  }
  return (
    <NewLeadDialog
      open
      onOpenChange={aoMudar}
      pipelineId={proposta.funil.id}
      stages={quadro.data.stages}
      settings={quadro.data.pipeline.settings}
      leads={quadro.data.leads}
      contactId={proposta.contato.id}
      sugestao={{
        titulo: proposta.titulo,
        funil: proposta.funil.nome,
        contato: proposta.contato.nome,
      }}
      onCreated={async (lead) => {
        if (!lead) {
          relatar(t("Negócio gravado. Confira o funil."), `/app/pipelines/${proposta.funil.id}`);
          return;
        }
        const r = await apiClient
          .get<{
            data: {
              id: string;
              organization_id: string;
              title: string;
              pipeline_id: string;
              contact_id: string;
            };
          }>(`/api/v1/leads/${lead.id}`)
          .catch(() => null);
        const ok =
          r?.data.id === lead.id &&
          r.data.organization_id === orgId &&
          r.data.pipeline_id === proposta.funil.id &&
          r.data.contact_id === proposta.contato.id &&
          r.data.title === lead.title;
        relatar(
          ok
            ? t("Negócio conferido após salvar.") + " " + lead.title
            : t("Negócio gravado. Confira o funil."),
          `/app/pipelines/${proposta.funil.id}?lead=${lead.id}`,
        );
      }}
    />
  );
}
