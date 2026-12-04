---
impacto: capacidade_nova
secao: adicionado
titulo: O diagnóstico mostra a assinatura do webhook do WhatsApp e a idade do último backup
---

Duas coisas que decidiam o dia do dono e não apareciam em lugar nenhum no `healthcheck.sh`:

**Entradas de fora.** O webhook `/api/v1/webhooks/waha/<token>` aceita entrega sem assinatura por
default — de propósito, porque o WAHA community não assina sem `WHATSAPP_HOOK_HMAC_KEY` no contêiner e
ligar a exigência sem o outro lado pararia a ingestão de todo mundo. O que faltava era o dono saber
ONDE ele está: agora o diagnóstico diz se a exigência está ligada, que hoje a barreira é o token do
caminho, e que a tela `/admin/sistema` mostra se as últimas entregas chegaram assinadas.

**Backups.** A retenção existe (`BACKUP_KEEP`, 14 por tipo), mas backup que parou de rodar não faz
barulho: o `backup.sh` erra para o `>/dev/null` do cron, e o dono só descobre no dia do restore. Agora o
diagnóstico mostra a idade do último dump (na pasta `BACKUP_DIR`, a mesma do `backup.sh`; recência por mtime, com `find -mmin`, e não pela data no
nome), o tamanho e quantos estão guardados, e avisa em amarelo quando o último passa de 48h.

Nenhuma das duas muda o código de saída do `healthcheck.sh`: quem decide `0` ou `1` continua sendo o
status do `/api/v1/health`. Nada muda para quem já está com tudo certo — as linhas aparecem verdes.
