---
impacto: nada_mudou
secao: corrigido
titulo: Foto deixa de esperar minutos quando falta credencial de IA — falha e avisa na primeira tentativa
---

Quando o modelo padrão da organização apontava para um provedor sem chave (o caso típico de organização nova, em que o agente usa outro provedor), toda foto levava cerca de dois minutos para receber resposta, enquanto texto e áudio saíam em vinte segundos — e a Central ficava vazia nesse intervalo. A leitura da imagem falhava com "organização sem credencial de IA utilizável", mas o produto tratava isso como erro passageiro: tentava de novo com espera crescente (1, 2, 4, 8 minutos) e só na quinta tentativa gravava a falha e avisava. Até lá a mídia ficava sem status, e a resposta de cada conversa esperava o teto de dois minutos antes de seguir sem a leitura.

Agora falta de credencial é reconhecida como erro permanente: a leitura termina em falha na **primeira** passada, com motivo legível e aviso na Central (o mesmo aviso de mídia não lida, que aponta Agente de IA › Provedores), e a resposta deixa de esperar pela leitura. Vale para imagem e documento; áudio e vídeo continuam caindo na escada de transcrição de sempre, porque o serviço de transcrição da instalação não depende de chave de IA. Erro de rede, 5xx e arquivo indisponível continuam sendo tentados com a mesma espera crescente de antes — o que mudou foi só o que nunca melhora esperando.

A mídia que falhou por falta de credencial **não** é lida sozinha depois que a chave aparecer: o aviso diz isso a quem opera, e as mídias seguintes já saem com a leitura. Um erro que sobe de qualquer handler de evento com a mesma classificação também deixa de gastar as cinco tentativas e vira evento morto na primeira, com o aviso correspondente na Central.
