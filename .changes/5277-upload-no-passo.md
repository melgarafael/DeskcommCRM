---
impacto: capacidade_nova
secao: adicionado
titulo: O passo do follow-up aceita arquivo enviado pela tela, não só link
---

O campo de anexo do passo de mensagem do follow-up era uma URL: quem não tinha o arquivo publicado em algum lugar não configurava imagem, vídeo, áudio nem documento. Agora o passo aceita **subir o arquivo** pela própria tela, com prévia do anexo atual e o botão de trocar ou remover.

O arquivo vai para o bucket privado (`whatsapp-media`, prefixo `<empresa>/followups/`) e o passo guarda o **caminho**, não a URL: o link é assinado na hora do envio, porque uma assinatura morreria durante a espera de dias do follow-up. O tipo e o tamanho são os do envio (imagem até 5 MB, áudio e vídeo até 16 MB, documento até 50 MB), então a tela não aceita nada que o canal recusaria. Colar uma URL continua funcionando exatamente como antes — nenhum follow-up já configurado precisa ser tocado.

Contribuição de @webtecnica (#5277).
