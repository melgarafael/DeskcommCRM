---
impacto: capacidade_nova
secao: adicionado
titulo: Material da empresa aceita vídeo (MP4, 3GP e MOV) com o teto de 16 MB do WhatsApp
---

O material cadastrado da empresa — o arquivo que o agente envia na conversa pelo
`send_message` com `material_id` — passa a aceitar **vídeo**, além de documento e imagem. O
arquivo sai como vídeo de verdade, na conversa, e não como link: é o caso do depoimento que a
lead precisa ver quando diz que não tem tempo.

O teto é o do WhatsApp, **16 MB** — não o do bucket, que continua com 50 MB. Acima dele o envio
é recusado com o número no texto e o agente responde sem prometer o arquivo, em vez de deixar o
provider falhar depois da cópia. O banco repete a mesma regra na linha do material, e o bucket
`crm-materiais` passa a aceitar os MIME de vídeo (antes o upload morria no Storage, sem mensagem).

Áudio continua fora: nota de voz não é material da empresa. No Instagram nada muda — o canal
segue só com PDF e imagem. A tela de cadastro do material (arquivo, nome, "quando enviar" e
agentes) não entra nesta fatia.
