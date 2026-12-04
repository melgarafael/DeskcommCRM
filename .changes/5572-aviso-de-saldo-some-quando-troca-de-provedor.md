---
impacto: nada_mudou
secao: corrigido
titulo: O aviso de saldo da IA some quando a medição do clima da conversa troca de provedor
---

A faixa que avisa que a IA ficou sem saldo continuava acesa por até 7 dias depois de a organização trocar de provedor, quando a falha antiga era da medição do clima da conversa: essas linhas não registravam de onde veio a escolha do modelo, e o aviso não tinha como saber que aquele ponto já usava outro provedor. Agora a medição do clima registra a origem da escolha, como os outros pontos de IA, e as falhas antigas sem origem deixam de avisar quando o ponto ou a organização passou a usar outro provedor. O histórico em Execuções continua com as linhas antigas.

Contribuição de @faru1983.
