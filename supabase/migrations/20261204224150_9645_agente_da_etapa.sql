-- manifest: **Cada etapa do funil pode ter um agente de IA (`crm_stages.agent_id`, nulo por padrão).** Quando um negócio entra numa etapa com agente, a conversa do contato passa para esse agente, a partir da próxima mensagem do cliente, pela passagem entre agentes que já existe (`transferirAgenteDaConversa`, motivo `regra_de_automacao`). Etapa sem agente segue como hoje (o roteador decide). A coluna é aditiva e a chave estrangeira é composta (organização + agente) para uma etapa nunca apontar para o agente de outra organização; ao apagar o agente, só `agent_id` volta a nulo.

alter table public.crm_stages
  add column if not exists agent_id uuid;

do $$ begin
  alter table public.crm_stages
    add constraint crm_stages_agent_mesma_org
    foreign key (organization_id, agent_id)
    references public.ai_agents (organization_id, id)
    on delete set null (agent_id);
exception when duplicate_object then null; end $$;

comment on column public.crm_stages.agent_id is
  'Agente de IA que passa a atender a conversa do contato quando um negócio entra nesta etapa (A15). Nulo = a etapa não troca o agente: o roteador decide, como sempre.';
