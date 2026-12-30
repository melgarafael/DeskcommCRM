// components/kanban/LeadDossier.anotacoes-do-cliente.test.tsx
/**
 * AS ANOTAÇÕES DO CLIENTE no topo do dossiê — issue #5713.
 *
 * ─── O pedido, como o autor o descreveu ─────────────────────────────────────
 *
 * Quem trabalha pelo funil quer bater o olho no card e ler as últimas demandas
 * do cliente ANTES de decidir qual conversa retomar no Inbox. Até aqui a
 * anotação da equipe só existia na lateral do Inbox e na ficha do contato:
 * ver a anotação a partir do funil custava abrir a conversa ou a ficha.
 *
 * A saída 1 da issue é explícita: REAPROVEITAR `AnotacoesDoCliente` no dossiê,
 * logo abaixo da barra de etapas, mesma fonte (`custom_fields.diag_observacoes`)
 * e mesmas regras de permissão — sem tabela nova e sem um segundo editor.
 *
 * ─── Por que a prova mede POSIÇÃO, e não só presença ────────────────────────
 *
 * "No topo do dossiê" é o pedido. Um bloco montado no rodapé, depois da linha
 * do tempo, também estaria "na tela" e não serviria para nada: quem abre o card
 * para decidir a próxima conversa não rola até o fim. Por isso a asserção
 * principal compara a posição do bloco com a da seção Contato, que é a
 * primeira seção da casca.
 *
 * ─── O que é mockado ────────────────────────────────────────────────────────
 *
 * As peças de dentro das seções (contato, campos, tarefas, timeline) são
 * marcadores, como no teste da casca (`LeadDossier.test.tsx`): o objeto aqui é
 * o bloco novo e o caminho de gravação dele. A ficha do contato é dublada em
 * `useContact`/`useUpdateContact`, então este arquivo NÃO exercita a rota — ele
 * prova que o dossiê chama o MESMO componente e a MESMA gravação do Inbox.
 */
import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Lead } from "@/lib/types/leads";

const CONTATO = "44444444-4444-4444-8444-444444444444";

const estado = vi.hoisted(() => ({
  /** O `custom_fields` que a ficha devolve na LEITURA. */
  campos: {} as Record<string, unknown>,
  /** O `custom_fields` relido na hora de salvar (o PATCH substitui o objeto). */
  relido: {} as Record<string, unknown>,
  anonimizado: false,
  papel: "agent",
  /** `access_mode` do acompanhamento administrativo, quando há. */
  suporte: null as string | null,
  atualizar: vi.fn(),
}));

vi.mock("@/components/pagamentos/CobrancasDoCliente", () => ({ CobrancasDoCliente: () => null }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useUser: () => ({
    id: "55555555-5555-4555-8555-555555555555",
    is_platform_admin: false,
    support: estado.suporte ? { access_mode: estado.suporte } : null,
  }),
  useActiveOrg: () => ({ role: estado.papel }),
  usePermission: () => false,
}));
vi.mock("@/hooks/contacts/useContact", () => ({
  useContact: () => ({
    data: { data: { custom_fields: estado.campos, is_anonymized: estado.anonimizado } },
    isLoading: false,
  }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutateAsync: estado.atualizar, isPending: false }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async () => ({ data: { custom_fields: estado.relido } })),
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/leads/useLeadTimeline", () => ({
  useLeadTimeline: () => ({
    itens: [],
    chegouAoVivo: new Set<string>(),
    isLoading: false,
    isError: false,
    realtimeStatus: "connected",
    seguranca: { divergencias: 0 },
  }),
}));
vi.mock("@/hooks/leads/useContatosRelacionados", () => ({
  chaveDosContatosRelacionados: (leadId: string | null) => ["contatos-relacionados", leadId],
  useContatosRelacionados: () => ({ data: { data: [] }, isLoading: false, isError: false }),
}));
vi.mock("./ContatoDoNegocio", () => ({ ContatoDoNegocio: () => <div data-peca="contato" /> }));
vi.mock("./LeadFieldsForm", () => ({ LeadFieldsForm: () => <div data-peca="campos" /> }));
vi.mock("./TarefasDoNegocio", () => ({ TarefasDoNegocio: () => <div data-peca="tarefas" /> }));
vi.mock("./PropostasDoNegocio", () => ({ PropostasDoNegocio: () => null }));
vi.mock("./ConversaNoDossie", () => ({ ConversaNoDossie: () => null }));
vi.mock("./ScoreSlot", () => ({ ScoreSlot: () => null }));
vi.mock("./OwnerBadge", () => ({ OwnerBadge: () => null }));
vi.mock("./ClassificacaoComercial", () => ({ ClassificacaoComercial: () => null }));
vi.mock("@/components/vendas/VendasDoNegocio", () => ({ VendasDoNegocio: () => null }));
vi.mock("./LeadTimeline", () => ({ LeadTimeline: () => <ul data-peca="linha-do-tempo" /> }));

window.HTMLElement.prototype.scrollIntoView ??= () => undefined;

import { LeadDossier } from "./LeadDossier";

const LEAD = {
  id: "lead-1",
  title: "Viagem Rio",
  contact_id: CONTATO,
  contact_phone: "+552****9999",
  value_cents: 250000,
  currency: "BRL",
  score: null,
  conversa: null,
  owner_kind: null,
  owner_user_id: null,
  owner_agent_id: null,
  owner_agent: null,
} as unknown as Lead;

function montarDossie(lead: Lead = LEAD, variante?: "painel" | "pagina") {
  return render(
    <LeadDossier
      open
      onOpenChange={() => undefined}
      variante={variante}
      lead={lead}
      pipelineId="funil-1"
      fieldDefs={[]}
      stageName="Novo"
    />,
  );
}

function blocoDasAnotacoes(): HTMLElement {
  const no = document.querySelector('[data-testid="dossie-anotacoes"]');
  expect(no, "o dossiê não montou o bloco das Anotações do cliente").not.toBeNull();
  return no as HTMLElement;
}

/** Um `data-testid` DENTRO do bloco novo — não casa com o resto do dossiê. */
function dentroDoBloco(id: string): HTMLElement | null {
  return document.querySelector(
    `[data-testid="dossie-anotacoes"] [data-testid="${id}"]`,
  ) as HTMLElement | null;
}

function exigirDentroDoBloco(id: string): HTMLElement {
  const no = dentroDoBloco(id);
  expect(no, `o bloco das anotações não tem ${id}`).not.toBeNull();
  return no as HTMLElement;
}

beforeEach(() => {
  estado.campos = {};
  estado.relido = {};
  estado.anonimizado = false;
  estado.papel = "agent";
  estado.suporte = null;
  estado.atualizar.mockReset().mockResolvedValue({});
  window.localStorage.clear();
});

describe("Anotações do cliente no topo do dossiê (#5713)", () => {
  it("⭐ a anotação aparece abaixo do cabeçalho e ANTES da seção Contato", () => {
    estado.campos = { diag_observacoes: "Loja de enxoval em Recife.\nEntregar à tarde." };
    montarDossie();

    const anotacao = exigirDentroDoBloco("anotacao-do-cliente");
    expect(anotacao.textContent).toContain("Entregar à tarde.");

    // O bloco novo está ACIMA da primeira seção da casca: é o que "no topo do
    // dossiê" quer dizer.
    const contato = document.querySelector('[data-secao="contato"]');
    expect(contato).not.toBeNull();
    expect(
      blocoDasAnotacoes().compareDocumentPosition(contato!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("na página inteira o MESMO bloco também está no topo", () => {
    estado.campos = { diag_observacoes: "Prefere contato por WhatsApp." };
    montarDossie(LEAD, "pagina");

    expect(exigirDentroDoBloco("anotacao-do-cliente").textContent).toContain("por WhatsApp");
  });

  it("⭐ salvar relê a ficha e troca SÓ a anotação — o mesmo caminho do Inbox", async () => {
    estado.campos = { diag_observacoes: "Cliente antigo." };
    // Na releitura há um campo que outro caminho gravou depois que o card abriu.
    estado.relido = { tamanho: "M", segmento: "Varejo infantil" };
    montarDossie();

    fireEvent.click(exigirDentroDoBloco("editar-anotacao"));
    fireEvent.change(exigirDentroDoBloco("texto-da-anotacao"), {
      target: { value: "Compra no atacado todo mês." },
    });
    fireEvent.click(exigirDentroDoBloco("salvar-anotacao"));

    await waitFor(() => expect(estado.atualizar).toHaveBeenCalled());
    expect(estado.atualizar).toHaveBeenCalledWith({
      custom_fields: {
        tamanho: "M",
        segmento: "Varejo infantil",
        diag_observacoes: "Compra no atacado todo mês.",
      },
    });
  });

  it("quem só lê recebe a anotação, mas não o botão de editar", () => {
    estado.campos = { diag_observacoes: "Combinado: entregar depois das 14h." };
    // Acompanhamento administrativo só-leitura: a rota recusaria a escrita
    // (`requireSupportWrite`), então a tela não pode oferecer o botão.
    estado.suporte = "support_readonly";
    montarDossie();

    expect(exigirDentroDoBloco("anotacao-do-cliente").textContent).toContain("14h");
    expect(dentroDoBloco("editar-anotacao")).toBeNull();
  });

  it("contato anonimizado não oferece escrita", () => {
    estado.anonimizado = true;
    montarDossie();

    expect(dentroDoBloco("adicionar-anotacao")).toBeNull();
  });

  it("negócio sem contato vinculado não monta o bloco", () => {
    montarDossie({ ...LEAD, contact_id: null } as unknown as Lead);

    expect(document.querySelector('[data-testid="dossie-anotacoes"]')).toBeNull();
  });
});
