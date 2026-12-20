---
impacto: nada_mudou
secao: corrigido
titulo: O administrador da instalação vê o caminho do seletor de organização, não o link que cria outra organização
---

Na instalação vazia, o administrador da plataforma sem organização selecionada via o aviso "Configure sua organização ou aceite um convite" com o link "Configurar minha organização", que abria `/get-started` e criava uma organização nova em vez de escolher a que já existe. Agora, para esse usuário, o aviso manda escolher a organização no seletor do topo ("Selecionar org") e não oferece o link para `/get-started`. Para os demais usuários, a frase e o link continuam iguais.
