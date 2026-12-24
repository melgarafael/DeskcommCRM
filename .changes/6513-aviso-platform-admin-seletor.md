---
impacto: nada_mudou
secao: corrigido
titulo: O administrador da instalação é levado a "Gerenciar organizações", não ao link que cria outra organização
---

Na instalação vazia, o administrador da plataforma sem organização selecionada via o aviso "Configure sua organização ou aceite um convite" com o link "Configurar minha organização", que abria `/get-started` e criava uma organização nova em vez de escolher a que já existe. Agora, para esse usuário, o aviso diz que ele não pertence a nenhuma organização e oferece o link "Gerenciar organizações" para `/admin/tenants` (o seletor do topo só lista os vínculos da pessoa e abriria vazio), e não oferece o link para `/get-started`. Para os demais usuários, a frase e o link continuam iguais.
