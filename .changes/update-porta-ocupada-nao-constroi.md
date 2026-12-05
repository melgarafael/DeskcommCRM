---
impacto: nada_mudou
secao: corrigido
titulo: A atualização com uma porta ocupada para e diz qual programa a ocupa, em vez de construir as imagens na VPS
---
Quando a atualização baixava as imagens da versão nova, mas um serviço não conseguia subir — o caso mais comum é a porta 443 ou 80 já tomada por outro programa do servidor, como um `tailscale serve` —, o `update.sh` concluía, errado, que as imagens "não serviam para esta VPS", anunciava um problema de arquitetura e passava de 15 a 25 minutos construindo as três imagens ali. A construção não libera porta: o CRM seguia fora do ar, e o worker e o scheduler podiam ficar rodando imagens feitas na própria VPS. Agora, se a imagem do app da versão nova já está no disco, a atualização não constrói nada: diz que um serviço não subiu, nomeia a porta ocupada e mostra qual processo a segura, e devolve a versão anterior como antes. A construção local continua acontecendo quando a imagem de fato não chega (arquitetura sem imagem publicada). Nenhuma ação é necessária na atualização.
