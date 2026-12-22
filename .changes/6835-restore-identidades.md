---
impacto: nada_mudou
secao: corrigido
titulo: Restaurar um backup num Supabase novo não perde mais as identidades de login
---

O `restore.sh` terminava com "✓ banco restaurado" e deixava `auth.identities` vazia quando o
destino era um Supabase recém-subido (recuperação de desastre numa VPS nova, ou a migração da
nuvem para o Supabase local). O `pg_dump` grava as tabelas de `auth` em ordem alfabética, e
`auth.identities` e `auth.mfa_factors` vêm antes de `auth.users`: num Supabase novo a chave para
`auth.users` já existe, e a carga delas falhava inteira.

- Depois da carga principal, o `restore.sh` carrega de novo, a partir do próprio dump, toda tabela
  de `auth` que o dump traz com linhas e que ficou vazia, até não haver mais progresso. Só tabela
  vazia é recarregada, então nada é duplicado.
- A conferência final passa a cobrir toda tabela de `auth` que o dump traz com linhas (menos
  `auth.schema_migrations`, que nunca bate entre versões), e não só `auth.users`. Se
  `auth.users`, `auth.identities` ou `auth.mfa_factors` voltarem com uma contagem diferente da do
  dump, o restore para com erro e nomeia a tabela, em vez de dizer ✓. Nas outras tabelas de
  `auth` (sessões, tokens, histórico), a diferença sai como aviso, com a tabela e as contagens,
  e o restore segue: perdê-las só faz quem estava conectado entrar de novo.

Quem já restaurou um backup num Supabase novo pode conferir com
`select count(*) from auth.identities;`: zero com usuários cadastrados é a perda descrita aqui.

Refs #6835.
