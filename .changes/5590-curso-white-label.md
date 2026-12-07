---
impacto: capacidade_nova
secao: adicionado
titulo: O curso visual ganha publicação com marca própria
---
O curso visual é montado como site estático e publicado fora do produto, então a tela Administração › Marca nunca chegava até ele: título, nome, cor principal e descrição pública estavam fixos na casca e no script da página. Agora a montagem aceita uma configuração explícita de marca em `CURSO_MARCA` — nome, logo, cor, título, descrição e caminho base — validada antes de qualquer escrita. Com configuração, o HTML gerado não guarda nenhuma ocorrência da marca padrão do produto, a logo é copiada de `curso/site/marca/` para o pacote e a cor entra depois do CSS do curso, vencendo a cascata inclusive no modo escuro. Sem configuração, o documento continua byte a byte igual ao de hoje, e nenhuma instalação precisa agir.

As fotografias das aulas continuam sendo da instalação capturada; trocar a marca dentro das imagens exige recaptura com a instalação já personalizada, e essa parte segue como pedido em aberto da #5590.

Contribuição de @webtecnica (#5590).
