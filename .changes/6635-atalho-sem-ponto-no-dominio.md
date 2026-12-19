---
impacto: nada_mudou
secao: corrigido
titulo: Funis: atalho do card com domínio sem ponto é recusado já ao salvar
---

Em Configurações › Funis, um atalho do card com endereço http:// ou https:// cujo domínio não tem ponto (por exemplo https://pedidos/?cliente={{erp_id}} ou http://localhost:3000/) era aceito ao salvar, mas nunca virava botão no card. Agora a linha do atalho mostra "Informe um domínio completo, com ponto (ex.: pedidos.empresa.com)." e o funil só salva depois de o endereço ser corrigido; a gravação no servidor recusa o mesmo endereço. Endereço com IP, como http://192.168.0.10/, continua aceito. Um funil que já tinha um atalho assim gravado vai pedir a correção desse endereço na próxima vez que suas configurações forem salvas. Nenhuma ação é necessária na VPS.

Contribuição de @webinstudio-plugins (a partir da #6598).
