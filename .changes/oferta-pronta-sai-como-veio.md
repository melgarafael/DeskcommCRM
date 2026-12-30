---
impacto: capacidade_nova
secao: adicionado
titulo: Oferta montada pelo sistema da empresa sai no WhatsApp igual ao original, com a imagem
---

Quando o servidor MCP externo da empresa devolve uma oferta pronta (mensagem e imagem), o agente envia a mensagem inteira, sem resumir nem partir em bolhas, e a imagem logo depois. Antes a IA reescrevia o texto e a imagem não saía. A mesma oferta não é enviada duas vezes na conversa, a não ser que o cliente peça. Se a imagem vencer ou falhar, o texto sai sozinho e o motivo fica no log, sem o endereço do arquivo.

Para usar, ligue a ferramenta `pulse_montar_oferta_extrato` do servidor externo na lista de ferramentas do agente. Sem ela ligada, nada muda.
