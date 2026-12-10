---
impacto: nada_mudou
secao: corrigido
titulo: As cercas de administrador de plataforma conferem também INSERT e DELETE
---
As policies de escrita das fatias da #5422 deixaram de ser uma `for all` e passaram a ser três (`_write` em UPDATE, `_insert`, `_delete`), todas com a mesma expressão. As duas cercas de administrador de plataforma conferiam só a `_write`, então o INSERT e o DELETE das 26 tabelas ficavam cobertos apenas pelo invariante de alcance de cada fatia — e uma regressão que perdesse o ramo `full` no DELETE não teria cerca nenhuma reclamando. Agora as duas medem os três comandos: catálogo (comando por policy e `fn_is_platform_admin_full` no INSERT e no DELETE, sem a função pura) e comportamento (`support_readonly` escreve 0 e `full` escreve 1; com fator cadastrado, `aal1` é recusado e `aal2` passa). Nada de produto, baseline ou workflow mudou: é teste, e a prova é a sabotagem que deixa as cercas vermelhas.
