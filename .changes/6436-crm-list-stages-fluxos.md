---
impacto: capacidade_nova
secao: adicionado
titulo: A leitura de etapas pelo MCP mostra os fluxos de follow-up que cada etapa arma
---

A ferramenta `crm_list_stages` passa a anexar a cada etapa o campo `fluxos`, com os fluxos de follow-up que entrar na etapa arma (id, nome e se dependem de um agente publicado), usando a mesma regra da API REST. Fluxos em rascunho ou desativados não aparecem, e quando a leitura dos fluxos falha o campo fica ausente em vez de vir vazio, para a integração distinguir "nenhum fluxo" de "não carregou". A ferramenta continua sendo de leitura, com escopo `mcp:read`.
