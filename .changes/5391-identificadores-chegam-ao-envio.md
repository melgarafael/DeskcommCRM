---
impacto: nada_mudou
secao: corrigido
titulo: Os identificadores escolhidos na regra de conversão chegam ao envio
---

Quando a regra de uma etapa escolhia quais dados do contato enviar à Meta ou ao Google, a escolha ficava só na configuração: o `user_data` continuava saindo com o telefone. Agora o envio da Meta leva exatamente os identificadores escolhidos (telefone, e-mail, nome, sobrenome, nascimento, cidade, estado, CEP, país e id do contato) e o upload do Google leva telefone, e-mail e nome. O hash de cada campo é calculado pela mesma régua que a plataforma usa — nome com acento e sobrenome composto deixam de sair com hash diferente do que ela calculou para o mesmo contato, e dado ausente ou e-mail torto não ocupam o campo. Sem escolha gravada, o evento continua saindo como hoje.
