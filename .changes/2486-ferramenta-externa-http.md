---
impacto: capacidade_nova
secao: adicionado
titulo: Ferramenta externa genérica (API HTTP) configurável por organização
---

O administrador cadastra uma API HTTP por organização em `POST /api/v1/external-http-tools` (método, `url_template` com variáveis só no caminho/consulta, parâmetros com tipo/obrigatoriedade, autenticação Bearer/API key com segredo cifrado em AES-GCM e categoria leitura/escrita). A ferramenta externa HTTP é um módulo opcional da instalação, `http_externo` (`MODULO_HTTP_EXTERNO`), **desligado de fábrica** no molde de `banco_externo` e `mcp_por_agente`: desligado, a rota de cadastro recusa com 422 `modulo_desligado` e a carga do turno não anexa a ferramenta; ligado na instalação e na empresa (camada por empresa em `organization_modules`), o comportamento abaixo vale. A lista sai sem o segredo (`external_http_tools_safe`). Escolhendo `http_externo:<slug>` em `tool_ids`, o agente recebe `crm_ext_<slug>` pelo mesmo `wrapMcpTool` das demais ferramentas — com auditoria, guarda de rede anti-SSRF sem redirecionamento e resposta tratada como dado não confiável, com o segredo redigido. Escrita é capacidade crítica e só monta por escolha explícita; não entra por pacote.
