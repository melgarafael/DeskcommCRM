---
impacto: nada_mudou
secao: corrigido
titulo: Reconectar um número já pareado não fica mais para sempre em «Preparando o código…»
---

Ao **Reconectar** um número já pareado, a janela do QR espera a sessão subir por 30 segundos. Se a sessão não sair de **STARTING** nesse prazo, a janela avisa que ela não subiu e oferece o botão **Gerar novo QR**, que chama a reconexão forçada (stop + logout + start) e devolve um código novo — mesmo com o número já pareado. O caminho normal continua igual: em SCAN_QR_CODE o QR aparece, em WORKING a janela fecha e em FAILED/STOPPED o botão **Gerar novo QR** já existente continua à mão.
