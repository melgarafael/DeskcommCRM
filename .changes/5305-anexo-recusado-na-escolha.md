---
impacto: nada_mudou
secao: corrigido
titulo: Anexo acima de 50 MB é recusado na hora de escolher, não depois de subir
---
O Inbox já prometia 50 MB e o servidor já recusava acima disso, mas a tela só descobria no fim do upload: a barra andava, o arquivo subia para o Storage e o envio falhava depois — ou pior, a mensagem ficava gravada e o canal recusava. Agora a escolha do arquivo confere o mesmo teto, com a mesma régua que o servidor usa, e avisa na hora ("O arquivo excede o limite de 50 MB."). A recusa do servidor continua valendo para quem chama a API direto, por token ou por MCP, e o anexo do negócio (campo de arquivo do funil) passa a ler o mesmo número em vez de uma cópia local. Arquivos entre 16 e 50 MB continuam subindo e ficando no CRM: o limite de 16 MB do WhatsApp vale para o envio, não para o anexo. Crédito: @webtecnica.
