---
impacto: capacidade_nova
secao: corrigido
titulo: O Documento do Inbox aceita qualquer arquivo e o que entra por ele sai como documento
---

O menu "+ › Documento" do Inbox aceitava só uma lista fixa de tipos (PDF, Office, TXT, CSV, ZIP, XML): uma foto, um `.odt`, um `.rar`, um `.heic` ou um `.json` não podiam ser escolhidos por ali. E, mesmo quando a foto entrava pelo menu, o envio olhava só o MIME e a mandava como imagem, convertida e comprimida.

Agora o Documento aceita qualquer arquivo, como no WhatsApp. O que é escolhido por ele sai SEMPRE como documento — mesmo foto ou vídeo —, sem conversão e com o nome original. Fotos e vídeos continua como antes, e arrastar e largar continua decidindo pelo tipo do arquivo. No Documento a recusa vira uma lista curta de executáveis e conteúdo ativo, pelo MIME ou pela extensão; as outras portas de upload (arrastar, colar, token e nota) seguem com a lista de aceite de antes. Nada de ação necessária na VPS.
