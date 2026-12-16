---
impacto: nada_mudou
secao: corrigido
titulo: Propostas: a checagem do teto de IA usa o mês de custo da organização
---

A tela do assistente de propostas confere se o teto mensal de IA já foi
atingido antes de oferecer o botão. Ela procurava o aviso do mês a partir do dia
1º no relógio do servidor (UTC), enquanto o bloqueio de verdade usa o mês no
fuso da organização. No Brasil, nas três últimas horas do mês (21h à meia-noite)
a conferência não via o aviso e dizia «disponível» para um assistente que o
bloqueio ia recusar. Agora as duas contas partem do mesmo início de mês.
