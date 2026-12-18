---
impacto: nada_mudou
secao: corrigido
titulo: Editar o horário diário da campanha com fim antes do início mostra o motivo, não erro 500
---

No ritmo de uma campanha, salvar uma janela diária em que o fim é igual ou menor que o início passava pelo banco e voltava como erro interno, com o nome da restrição no corpo da resposta. Agora a edição recusa com a mesma frase da criação — "A janela precisa terminar depois de começar." — e qualquer recusa de restrição do banco chega como erro de validação legível, sem o texto da restrição.
