---
impacto: nada_mudou
secao: corrigido
titulo: A atualização diz por que um módulo opcional ficou suspenso, e de quem é a tabela
---

Quando a conferência do banco barrava a atualização por causa de um módulo opcional `suspenso`, a tela mostrava só o nome do módulo e mandava olhar a coluna `modulos_instalados.motivo_suspensao` — e, logo abaixo, "guarde a mensagem e peça ajuda". A causa existia e não chegava a quem opera: no caso do #5537 era `must be owner of table contact_identities`, porque o schema passou a rodar pela conexão de `SUPABASE_DB_ADMIN_URL` e as funções antigas continuaram com o dono anterior.

Agora o passo do banco lê a coluna e imprime, para cada módulo suspenso, o motivo e — quando o motivo é de posse — de quem é a tabela e qual conta está aplicando o schema. É a leitura que decide o que fazer, e ela continua vindo de um SELECT separado: a mensagem do `baseline.sql` segue sem o motivo, porque um `already exists` repetido ali seria engolido pela lista de erros benignos do kit.

**Não é mudança de instalação:** nada é aplicado no banco por este PR e nenhum dono de objeto é alterado — alinhar a posse é da `fn_normalizar_posse_do_public()`, que já roda no schema. Quem atualiza não precisa fazer nada além do que já fazia; a diferença é que a tela passa a dizer a causa quando houver módulo suspenso.

Crédito: @webtecnica.
