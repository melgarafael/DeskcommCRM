---
impacto: nada_mudou
secao: corrigido
titulo: Módulo conectado: quadro aproveita a altura da janela
---

Em `/app/m/<módulo>`, a página inteira desenhava o quadro dentro de um segundo padding além do `<main>` e com piso de `70vh`, deixando uma faixa morta abaixo do iframe e rolagem interna precoce. O wrapper da rota deixa de somar padding e fecha a altura na viewport (descontando a barra do topo, as faixas de cima e o rodapé reservado); o `QuadroDoModulo` em página inteira passa a ocupar `flex-1 min-h-0` no container e no iframe. O painel lateral (`PainelDoModulo`) mantém o comportamento anterior, com o mesmo piso de `70vh`.
