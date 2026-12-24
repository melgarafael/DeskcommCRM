---
impacto: capacidade_nova
secao: alterado
titulo: Token de API não lê nem altera contato marcado como pessoal
---

Contato marcado como pessoal é lido só pela pessoa que o marcou, e um token de API não é uma pessoa.
A regra vale para o contato e para conversa, negócio, proposta, tarefa, demanda, retorno, compromisso,
comanda, reserva, saldo de fidelidade e ficha de módulo ligados a ele. Você não precisa fazer nada, e as telas não mudam.

Se você tem uma integração que usa a API com token, conte com estas respostas:

- **Pelo endereço**, como `/contacts/<id>`, `/leads/<id>`, `/proposals/<id>` ou `/tasks/<id>` e o que
  vem depois deles: `404 not_found`, igual a um id que não existe na empresa. Isso inclui o
  `PATCH /leads/<id>` e as consultas ligadas a um contato, como `/contacts/<id>/compras` e
  `/contacts/<id>/proposals`, que com id inexistente respondem `404`, e não uma lista vazia.
  Alterar, apagar ou decidir uma proposta que não existe também responde `404`.
- **Nas listas** desses itens: a linha não vem. `GET /contacts?pessoais=true` devolve uma lista vazia.
  Nas comandas, atividades, reservas e fichas de módulo a página pode vir com menos linhas do que o
  limite pedido: siga pelo cursor ou pelo total, não pelo tamanho da página.
- **Nos destinatários de campanha**: a linha vem sem o nome do contato.
- **Com o id no corpo do pedido**, ao juntar contatos, marcar compromisso, criar tarefa ou proposta e
  testar um agente: a mesma resposta de um id que não existe. Criar negócio e enviar mensagem para
  esse contato respondem `403`, com o texto "Contato marcado como pessoal.".
- **No histórico de uma conversa**, em `/conversations/<id>/messages`: `404 not_found`, igual a uma
  conversa que não existe.
- **No saldo de fidelidade**: saldo zero e extrato vazio, igual a um contato sem movimento.
- **Na auditoria**: a linha ligada a um desses contatos continua na lista, com `metadata` nulo. Também sai
  com `metadata` nulo a linha que não permite saber a que contato pertence, como a de um negócio apagado.
- **Na importação**: a prévia responde `ja_existe` sem o nome do contato nem o de quem o atende. Em
  `/imports/<id>`, a linha ligada a contato pessoal não vem nem entra nas contagens, e a que ficou de fora
  por já existir um contato vem com `raw_data` e `normalized_data` nulos. Acrescentar etiquetas pela
  planilha não altera a ficha pessoal: ela conta como duplicada pulada.
- **Nas execuções de automação**: a execução ligada a um contato pessoal não vem.
- **Ao desligar um contato pessoal de um negócio**: `removido: false`, igual a um contato sem vínculo.
- **Nas métricas** lidas por token: algumas contagens deixam de fora o que é de contato pessoal e podem
  ficar abaixo do número da tela.

Marcar e desmarcar um contato como pessoal funciona pela API. Ao marcar um contato que já é pessoal, a
resposta traz só `id` e `is_personal`. A importação reconhece o contato pessoal e não cria outro igual,
e o compromisso dele ocupa a agenda no cálculo de horários livres.

O agente de IA recebe a mesma resposta de compromisso inexistente ao remarcar ou cancelar um
compromisso de contato pessoal.
