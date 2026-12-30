---
impacto: capacidade_nova
secao: corrigido
titulo: O áudio do cliente pode ser transcrito pelo Azure OpenAI
---

Em Provedores, "Ouvir o áudio do cliente" já aceitava um serviço compatível com OpenAI, mas com o Azure OpenAI toda transcrição falhava com erro 404, porque o Azure atende áudio em outro endereço. Agora o CRM chama o endereço certo. Use o mesmo endereço da conversa e, no modelo, o nome do deployment. Os outros serviços continuam como estavam. Crédito: @lzandonadi.
