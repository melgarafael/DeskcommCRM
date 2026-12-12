---
impacto: nada_mudou
secao: corrigido
titulo: O anexo de uma mensagem agendada sai na conversa nova do mesmo número
---

Quando o número de WhatsApp cai e é conectado de novo por QR, a conversa mais recente do contato pode ser outra. A mensagem agendada já passava a sair por ela, mas o PDF ou a imagem continuava guardado na pasta da conversa anterior, e o envio recusava o caminho: a mensagem ficava como «Falhou» e, numa série diária, falhava de novo todos os dias.

Agora o arquivo é copiado para a conversa que vai receber o envio antes da troca, e o caminho novo é gravado no próprio agendamento — a legenda sai junto e a próxima ocorrência da série já usa o caminho certo, sem copiar de novo. O original continua na conversa antiga, para as mensagens que já o usaram.

Se o armazenamento não copiar na hora, o agendamento espera e tenta de novo por até 30 minutos; passado esse prazo a ocorrência fica registrada como falha («o anexo não estava disponível no armazenamento») e a série segue para a próxima data, em vez de ficar presa para sempre.

Agendamentos que já tinham passado para a conversa nova e vinham falhando todos os dias também voltam a sair: o arquivo é buscado na pasta em que de fato está.
