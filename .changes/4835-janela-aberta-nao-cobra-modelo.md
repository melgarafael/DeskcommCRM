---
impacto: nada_mudou
secao: corrigido
titulo: Passo de modelo de marketing com a janela de 24 h já aberta sai como texto livre, sem a tarifa de modelo de marketing
---

Quando um passo de acompanhamento aponta para um modelo aprovado de **marketing** e a janela de 24 horas da conversa **já está aberta** — o cliente escreveu nas últimas 24 horas —, o mesmo texto do modelo sai como mensagem livre, sem a tarifa de modelo de marketing. É o texto que o cliente já receberia; o que muda é a via de envio. O passo não é pulado, então o contato recebe a mensagem como antes, e o dossiê do acompanhamento registra "Nenhum modelo pago foi enviado — a janela de 24 horas já estava aberta".

A troca vale só para modelo de marketing sem botão, carrossel, mídia no cabeçalho (imagem, vídeo, documento, localização) ou rodapé: o texto sozinho perderia essas partes, e aí o modelo aprovado continua saindo. Modelos de utilidade, de autenticação ou sem categoria também continuam saindo como modelo — a mensagem livre dentro da janela só é gratuita até uma franquia mensal, então ali a economia não é certa. A espera curta que já existia antes do primeiro modelo pago continua igual e agora tem teto de 30 segundos: um valor maior em `FOLLOWUP_CARENCIA_DO_MODELO_MS` é aparado, para um lead recém-chegado nunca ficar sem resposta por causa de configuração. Nenhuma ação é necessária na atualização, e nada muda nos canais por QR (que não têm janela de 24 horas).
