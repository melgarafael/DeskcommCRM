---
impacto: capacidade_nova
secao: alterado
titulo: Token de API não lê nem altera contato marcado como pessoal
---

Contato marcado como pessoal é lido só pela pessoa que o marcou. Um token de API não é uma pessoa,
então, para ele, esse contato responde como se não existisse. A regra acompanha tudo o que é do
contato: conversa, negócio, proposta, tarefa, demanda, retorno, compromisso, comanda, reserva e ficha
de módulo. Você não precisa fazer nada, e as telas não mudam.

Se você tem uma integração que usa a API com token, conte com estas respostas:

- **Pelo endereço**, como `/contacts/<id>`, `/leads/<id>`, `/proposals/<id>` ou `/tasks/<id>` e o que
  vem depois deles: `404 not_found`, igual a um id que não existe na empresa. Isso inclui o
  `PATCH /leads/<id>` e as consultas ligadas a um contato, como `/contacts/<id>/compras` e
  `/contacts/<id>/proposals`, que com id inexistente respondem `404`, e não uma lista vazia.
  Alterar, apagar ou decidir uma proposta que não existe também responde `404`.
- **Nas listas**: a linha não vem. `GET /contacts?pessoais=true` devolve uma lista vazia. Nas comandas,
  atividades, reservas e fichas de módulo a página pode vir com menos linhas do que o limite pedido:
  siga pelo cursor ou pelo total, não pelo tamanho da página.
- **Com o id no corpo do pedido**, ao juntar contatos, marcar compromisso, criar tarefa ou proposta e
  testar um agente: a mesma resposta de um id que não existe.
- **Na auditoria**: a linha continua na lista, com `metadata` nulo.
- **Nas métricas** lidas por token: algumas contagens deixam de fora o que é de contato pessoal e podem
  ficar abaixo do número da tela.

Continuam iguais: marcar e desmarcar um contato como pessoal pela API, com uma diferença na resposta de
quem marca um contato que já é pessoal, que traz só `id` e `is_personal`; a importação, que reconhece
o contato pessoal e não cria outro igual; e o cálculo de horários livres, em que o compromisso de um
contato pessoal ocupa a agenda.
