---
impacto: nada_mudou
secao: corrigido
titulo: Inbox deixa de disparar o erro de hidratação do React (#418) ao abrir
---

Abrir a Inbox numa instalação nova não dispara mais o `Minified React error #418` (falha de hidratação) a cada carga. A lista de conversas agora só troca o esqueleto pela resposta depois de hidratar — a resposta vazia que chega no meio da hidratação deixava de bater com o HTML do servidor. E os relógios da tela (selo da janela de 24h, "Aguardando há…", hora do canto da linha, botão de vídeo e balão de mídia) começam no instante em que o servidor pintou a página, em vez da hora do navegador, e só depois de montar passam a ler o relógio de quem está olhando — a atualização automática continua a cada 30 s. Nada muda no que a tela mostra: só a primeira renderização deixa de divergir do servidor.
