---
impacto: nada_mudou
secao: corrigido
titulo: Arquivo recebido pelo WhatsApp não some antes de o CRM guardar, mesmo quando chegam vários de uma vez
---

Quando um cliente mandava muitos arquivos de uma vez, alguns ficavam sem o anexo na conversa, com o aviso de que a mídia não pôde ser baixada. O serviço do WhatsApp apagava cada arquivo três minutos depois de recebê-lo, e o CRM, que guarda os arquivos um por vez, às vezes só chegava a algum deles depois disso.

Agora o arquivo fica disponível por uma hora, tempo de sobra para o CRM guardá-lo mesmo quando precisa tentar de novo, e fica no volume de mídia em vez de numa pasta que se perdia ao reiniciar. Não é preciso mudar nada na instalação: vale a partir desta atualização.

Contribuição de @angelusbr, a partir da issue #5614.
