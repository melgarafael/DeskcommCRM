---
impacto: capacidade_nova
secao: adicionado
titulo: Status do atendente — Online, Ausente com motivo e Offline
---

O menu do usuário (o avatar no topo) ganhou o **status de quem atende**: **Online**, **Ausente** ou **Offline**, com um ponto colorido sobre o avatar. Ao escolher **Ausente**, a pessoa informa o motivo com um clique (Almoço, Intervalo, Reunião, Treinamento) ou por texto livre de até 80 caracteres.

Ausente **não recebe conversa nova**: o motivo desliga o plantão no próprio banco, e o roteamento continua lendo o plantão como sempre. Para voltar, basta escolher Online — o motivo some sozinho. Online é quem está de plantão **e** com o CRM aberto; fechar o navegador mostra Offline, mas não desliga o plantão (a regra de que a presença nunca decide por você continua de pé).

O status aparece também na transferência — cada atendente com o seu ponto e o motivo da ausência, e cada fila com quantas pessoas estão online — e na tela **Equipe**, com o selo "Ausente · motivo".

Nada muda para quem não usar: sem motivo gravado, o plantão funciona exatamente como antes. A atualização acrescenta duas colunas a `attendant_availability` pelo `update.sh`, sem ação manual.
