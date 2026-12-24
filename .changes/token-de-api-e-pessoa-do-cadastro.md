---
impacto: capacidade_nova
secao: alterado
titulo: Token de API não lê nem altera a pessoa do cadastro ligada a contato pessoal
---

No módulo **Empresas e pessoas**, a pessoa com algum contato marcado como pessoal segue a regra desse
contato: um token de API não a lê nem a altera. A pessoa sem contato ligado continua disponível. Você não
precisa fazer nada, e as telas não mudam.

Se você tem uma integração que usa a API com token, conte com estas respostas:

- **Pelo endereço**, em `/people/<id>`: `404 not_found`, igual a um id que não existe na empresa.
- **Na lista** `/people`: a pessoa não vem nem entra no total.
- **Na ficha da empresa**, em `/companies/<id>`: o vínculo dela não vem em `people`. Alterar esse vínculo em
  `/company-people/<id>` responde `404`.
- **Com o id no corpo do pedido**, ao vincular uma pessoa a uma empresa ou ligar um contato a uma pessoa: a
  mesma resposta de um id que não existe.
- **No quadro do funil**: o nome da empresa que viria do vínculo dessa pessoa não aparece no negócio.
- **Na importação**, em `/imports/<id>`: a linha sem contato ligado vem com `raw_data` nulo. Nela,
  `normalized_data` vem só quando a linha é só de empresa, sem nome de pessoa, telefone nem e-mail.

A importação continua reconhecendo os contatos que já existem, inclusive os pessoais, para não criar um
repetido.
