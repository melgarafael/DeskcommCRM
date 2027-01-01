---
impacto: capacidade_nova
secao: adicionado
titulo: Enviar arquivos compactados (.zip, .rar, .7z, .tar e .gz) pelo Inbox
---

O anexo de documento do Inbox passa a aceitar arquivos compactados `.rar`, `.7z`,
`.tar` e `.gz`, além do `.zip` que já era aceito. No Windows, o navegador costuma
enviar esses arquivos sem informar o tipo, e o envio era recusado com "Tipo de
arquivo não suportado"; agora o tipo é reconhecido pela extensão do nome. O `.zip`
que o Windows manda como `application/x-zip-compressed` também era recusado e
passa a ser aceito. Vale no Inbox, nas notas internas e no material da empresa.
Qualquer outro arquivo sem tipo continua sendo recusado.
