---
impacto: nada_mudou
secao: corrigido
titulo: Escritas de agenda, de contato e exclusão de tarefa: o que a ferramenta responde quando a operação termina em erro de status 500 ou maior
---

Quem opera a instalação não precisa fazer nada.

`crm_book_appointment`, `crm_reschedule_appointment`, `crm_cancel_appointment`, `crm_confirm_appointment`, `crm_set_appointment_outcome`, `crm_update_contact`, `crm_create_contact` e `crm_delete_task` respondem ao erro da API com um objeto, sem lançar: o campo do verbo vem `false` (`marcado`, `remarcado`, `cancelado`, `confirmado`, `registrado`, `atualizado`, `criado`, `deleted`), ao lado de `motivo` e `mensagem`. Essa forma e o `motivo` não mudam.

Quando o erro tem status 500 ou maior (nas de agenda, salvo o caso do parágrafo depois da lista):

- a mensagem do erro vai ao log do servidor (os primeiros 500 caracteres), na linha `[mcp] a ferramenta não concluiu`, com o nome da ferramenta em `onde` e o `request_id` da chamada. `crm_find_and_book_appointment` marca pelo handler de `crm_book_appointment`, e a linha sai com esse nome;
- em `crm_update_contact`, `crm_create_contact` e `crm_delete_task`, `mensagem` começa pelo mesmo texto de antes ("não consegui gravar agora; o cadastro ficou como estava.", "não consegui cadastrar agora; o cadastro ficou como estava." e "não consegui completar agora.", nessa ordem) e passa a terminar com "Se repetir, informe o request_id … a quem administra a instalação (o detalhe fica no log do servidor).", com o `request_id` da chamada no lugar das reticências;
- nas cinco ferramentas de agenda, `mensagem` começa pelo mesmo texto de antes e passa a terminar com "Daqui não dá para saber se algo foi gravado. Para investigar, informe o request_id … a quem administra a instalação (o detalhe fica no log do servidor).", com o `request_id` da chamada no lugar das reticências.

Nas cinco ferramentas de agenda, quando o erro de status 500 ou maior tem a mensagem marcada no código como escrita para quem chamou, `mensagem` é essa mensagem inteira, e a ferramenta não acrescenta linha ao log.

Com erro de status abaixo de 500, a resposta é a de antes.
