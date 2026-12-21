---
impacto: capacidade_nova
secao: adicionado
titulo: Conexão Oracle em modo somente leitura no banco externo
---

O módulo de banco de dados externo passa a aceitar **Oracle** como tipo de banco, na fatia de leitura da issue #6428. O motor usa o driver `oracledb` em modo thin (JavaScript puro, sem Oracle Instant Client nem Oracle Client instalados no servidor), conecta com `host:porta/service_name` (porta padrão 1521), lê o catálogo por `ALL_TABLES`, `ALL_VIEWS` e `ALL_TAB_COLUMNS` filtrado pelo owner do usuário e executa cada leitura depois de `SET TRANSACTION READ ONLY`. O teste de conexão confere os privilégios e mostra aviso amarelo quando o usuário pode escrever; se não conseguir conferir, pede conferência manual.

No formulário, o campo "Banco de dados" vira "Service name" quando o tipo é Oracle. Receitas prontas, escrita controlada, catálogo de operações e credencial separada **não** entram nesta fatia: o Oracle responde `receita_nao_suportada_no_motor` como o PostgreSQL.
