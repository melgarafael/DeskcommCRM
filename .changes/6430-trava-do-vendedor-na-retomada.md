---
impacto: capacidade_nova
secao: adicionado
titulo: Vendedor só lê enquanto a IA conduz a retomada
---

Enquanto a IA conduz a conversa — inscrição de follow-up ativa (`active` ou `waiting_reply`) ou conversa devolvida ao automático —, o vendedor responsável (papel `agent`) só pode ler a conversa e o card: o envio de mensagem e a movimentação do card são recusados com `403 ia_conduzindo_conversa`.

Gerente e administrador continuam podendo assumir e operar. Quando o cliente responde e a IA faz a passagem, o vendedor volta a enviar e a mover o card. Respostas recebidas do cliente e mensagens de sistema não passam pela trava.
