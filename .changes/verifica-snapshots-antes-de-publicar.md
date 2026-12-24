---
impacto: nada_mudou
secao: corrigido
titulo: Backups descartam arquivos de sessões e anexos corrompidos antes da retenção
---

O kit agora confere o arquivo compactado inteiro e a estrutura do tar antes de publicar os snapshots de sessões do WhatsApp e anexos do servidor único. Assim, uma cópia corrompida não ocupa a vaga de uma cópia válida na retenção. A falha nos anexos continua interrompendo o backup; uma falha nas sessões ainda permite salvar o banco e aparece como aviso.
