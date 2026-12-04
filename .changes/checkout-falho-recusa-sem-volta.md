---
impacto: nada_mudou
secao: corrigido
titulo: A atualização pela tela que não consegue trocar para a versão nova avisa que recusou, em vez de dizer que voltou
---

Quando a troca para a versão nova não acontece (por exemplo, porque um arquivo
do sistema foi alterado no servidor enquanto o backup rodava), nada foi trocado
e a versão atual segue no ar. Mesmo assim, a atualização pedida pela tela
reiniciava os serviços e o painel dizia que tinha voltado para a versão
anterior. Agora ela termina como recusa, como já acontecia quando o backup
preventivo falha: os serviços não são reiniciados, o painel mostra o motivo, e
nenhuma vigília de volta automática é armada.
