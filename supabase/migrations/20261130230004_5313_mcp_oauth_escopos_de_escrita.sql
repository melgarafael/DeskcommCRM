-- manifest: Conexão OAuth do MCP pode receber `contacts:write` e `conversations:write` (#5313). As constraints de escopo das duas tabelas (`mcp_oauth_codigos_escopos_check` e `mcp_oauth_concessoes_escopos_check`) só admitiam `mcp:read`/`mcp:write`, então o insert do código com "Ler e alterar" marcado batia em `23514` e o consentimento respondia 500. O vocabulário passa a ser o de `ESCOPOS_CONHECIDOS` (`lib/mcp/oauth/config.ts`). Nada é concedido a mais: quem escolhe "Somente ler" continua `["mcp:read"]`. Espelho no baseline: bloco canônico das duas tabelas e apêndice no fim.
alter table public.mcp_oauth_codigos
  drop constraint if exists mcp_oauth_codigos_escopos_check;

alter table public.mcp_oauth_codigos
  add constraint mcp_oauth_codigos_escopos_check
  check (cardinality(escopos) >= 1 and escopos <@ array['mcp:read', 'mcp:write', 'contacts:write', 'conversations:write']::text[]);

alter table public.mcp_oauth_concessoes
  drop constraint if exists mcp_oauth_concessoes_escopos_check;

alter table public.mcp_oauth_concessoes
  add constraint mcp_oauth_concessoes_escopos_check
  check (cardinality(escopos) >= 1 and escopos <@ array['mcp:read', 'mcp:write', 'contacts:write', 'conversations:write']::text[]);

notify pgrst, 'reload schema';
