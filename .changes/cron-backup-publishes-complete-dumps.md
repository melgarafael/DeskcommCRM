---
impacto: nada_mudou
secao: corrigido
titulo: Falha no backup diário do banco deixa de publicar um arquivo incompleto
---

No backup diário do guia de instalação própria, o arquivo `.dump` só aparece depois que a cópia termina. Se a conexão falhar ou a cópia for interrompida, uma nova tentativa no mesmo segundo também preserva o backup que já tinha terminado.
