---
impacto: capacidade_nova
secao: adicionado
titulo: Integrações pelo conector MCP agora cadastram cliente sem enviar mensagem nem criar negócio
---

O conector MCP ganha a ferramenta `crm_create_contact`: cadastra um cliente novo com nome e telefone ou e-mail, sem enviar mensagem, sem abrir conversa e sem criar negócio. Serve para rotinas que copiam clientes de outro sistema (um ERP, por exemplo) para o CRM. Se o telefone ou o e-mail já pertence a um contato da empresa, nada é criado e a ferramenta devolve o cadastro que já existia. A ferramenta só grava com a permissão de cadastrar contatos (`contacts:write`) marcada na conexão; sem ela, recusa. Durante um atendimento, o agente não cadastra outra pessoa por ela. Crédito: @webtecnica.
