---
impacto: capacidade_nova
secao: adicionado
titulo: Nos fluxos de follow-up, a condição pode perguntar se a tarefa que o próprio fluxo criou já foi concluída
---

O nó «Lembrete interno» cria uma tarefa para alguém da equipe, como «Ligar para o cliente», mas o fluxo não tinha como saber se ela tinha sido feita. Por isso a mensagem do dia 6 saía mesmo para quem já tinha recebido a ligação no dia 3.

Agora a condição tem o campo «Tarefa criada por este fluxo (foi concluída?)». No painel, você escolhe qual «Lembrete interno» do fluxo ela consulta e responde sim ou não. A resposta é conferida de novo logo antes do envio, então concluir a tarefa durante a espera já segura a mensagem. Se o fluxo ainda não tem um «Lembrete interno», o painel avisa que é preciso pôr um antes. A publicação recusa a regra que não aponta para um nó de tarefa do próprio fluxo.

Tarefas antigas e tarefas criadas à mão não têm vínculo com fluxo. Para elas, a condição não se cumpre nem com «sim» nem com «não», então não libera envio.

Contribuição de @webtecnica, a partir da issue #5345 (#5401).
