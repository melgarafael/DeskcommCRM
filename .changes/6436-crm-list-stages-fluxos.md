---
impacto: capacidade_nova
secao: adicionado
titulo: A leitura de etapas pelo MCP mostra, quando pedido, os fluxos de follow-up que cada etapa arma
---

A ferramenta `crm_list_stages` ganha o parâmetro opcional `incluir_fluxos`, desligado por padrão. Quando ele vem ligado, ela anexa a cada etapa o campo `fluxos`, com os fluxos de follow-up que entrar na etapa arma (id, nome e se dependem de um agente publicado), usando a mesma regra da API REST. Fluxos em rascunho ou desativados não aparecem, e quando a leitura dos fluxos falha o campo fica ausente em vez de vir vazio, para a integração distinguir "nenhum fluxo" de "não carregou". Sem o parâmetro a resposta é a de antes, e o agente que conversa com o cliente não lê os fluxos. A ferramenta continua sendo de leitura, com escopo `mcp:read`.
