---
impacto: nada_mudou
secao: corrigido
titulo: Retomar a IA por integração (token ou MCP) passa a valer no turno seguinte
---

A conferência que cala a IA quando o outro lado parece atendimento automático
usa como marco a última retomada feita pela tela. Quem retomava por token ou pelo
comando do MCP só limpava o silêncio e não gravava esse marco: a conversa voltava
a ser calada no turno seguinte, com as mesmas mensagens do robô que causaram o
primeiro silêncio.

Agora a retomada por token e pelo comando do MCP grava o mesmo marco que a tela,
na mesma escrita que limpa o silêncio. No caminho por integração, o marco só é
gravado quando havia silêncio vigente para limpar; depois de uma primeira
retomada concluída, repetir a chamada não move o horário, e silêncio já vencido
não cria um marco novo. O contato marcado como sempre atendimento humano
(`contacts.ai_opt_out`) também passa a aparecer como bloqueio na resposta da
integração, em vez de "automação liberada".

Contribuição de @yunshu0909, a partir da issue #5568.