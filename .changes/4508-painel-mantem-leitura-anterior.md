---
impacto: nada_mudou
secao: corrigido
titulo: O painel do contato mantém o que já leu quando a API demora, e avisa em vez de esvaziar
---
Com a API REST lenta ou fora (tempo esgotado, 502/504/522 do gateway), o painel lateral da conversa apagava todas as seções e passava a mostrar "Não consegui ler estes dados." em cada uma — inclusive quando ele já tinha lido aquele contato segundos antes. Qualquer releitura (mensagem nova, troca de responsável, pausa do robô ou o botão "Tentar de novo") esvaziava o que estava na tela, e quem atendia perdia o histórico, os negócios e as demandas do cliente no meio do atendimento.

Agora a releitura que falha só apaga quando o painel ainda não tinha nada **daquele** contato: se a leitura anterior é do mesmo contato, o conteúdo continua na tela e um aviso no topo diz "A última leitura deste contato falhou. Os dados abaixo são da leitura anterior.", com o botão "Tentar de novo" que relê sem recarregar a página. A primeira leitura que falha continua dizendo que não conseguiu ler — nada de esqueleto eterno nem de "Sem negócios" em cima de um erro —, e trocar de contato durante a falha não mostra o painel do contato anterior.

Não há nada a fazer na atualização.
