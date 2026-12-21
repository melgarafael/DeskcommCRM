---
impacto: nada_mudou
secao: corrigido
titulo: O worker de voz passa a respeitar o agente gravado na ligação (base para o Cold Call)
---

Uma ligação criada com `voice_calls.ai_agent_id` preenchido era atendida pelo primeiro agente de voz ativo da organização, ignorando o agente da linha. Agora o worker busca esse agente pelo id, desde que seja da mesma organização, do canal de voz e esteja ativo, e a sessão usa o prompt, a voz e a configuração dele; quando a coluna está vazia, aponta para um agente inválido, de outra organização, de outro canal ou inativo, a ligação continua caindo num agente de voz ativo da organização, como antes, e sem agente ativo encerra igual. A rota `POST /api/v1/calls` segue sem preencher a coluna; quem grava a ligação com o id passa a ser respeitado. O agente escolhido por número na tela de Telefonia ainda não é aplicado à ligação recebida.

Refs #6029.
