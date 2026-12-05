---
impacto: nada_mudou
secao: corrigido
titulo: Passagem explícita de conversa entre agentes de IA deixa de ser desfeita pelo classificador
---

Com o roteador de intenção ligado, passar uma conversa de um agente de IA para outro — pela ação de transferir ou pela ferramenta que o próprio agente chama — valia até o classificador discordar. O turno seguinte já regravava o carimbo que marcava a passagem, então a primeira mensagem que o classificador entendesse, com confiança, como outro assunto devolvia a conversa para outro agente: a decisão de quem transferiu era desfeita por um palpite, no turno seguinte ou alguns turnos depois.

Agora a passagem explícita é mantida enquanto o agente de destino for o mesmo, turno após turno, mesmo que o classificador leia outro assunto com confiança alta. Ela só cai quando alguém a desfaz de propósito: uma nova passagem explícita, a assunção por uma pessoa, ou o agente de destino deixar de responder (pausado, arquivado ou fora do roteador) — nesse último caso vale o classificador, para a conversa não ficar em silêncio. Conversas sem passagem explícita seguem exatamente como antes: o classificador continua trocando o agente quando o assunto muda, e a primeira mensagem de uma conversa nova continua sendo classificada normalmente.

Nenhuma ação é necessária na atualização: a mudança é só de comportamento do roteador, sem migração nem ajuste de configuração.

Contribuição de @webtecnica (#4318).
