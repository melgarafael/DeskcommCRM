---
impacto: capacidade_nova
secao: adicionado
titulo: O contato do CRM vai para a agenda do celular com o nome que a equipe deu
---

A ficha do contato ganhou o botão "Salvar na agenda do celular", e a tela de Contatos ganhou a mesma ação em lote para os selecionados (até 500 por vez, como a sincronização da agenda). O arquivo é um vCard 3.0 com o nome do CRM — não o nome de perfil do WhatsApp — e com `;` e `,` escapados em `N` e `FN`, como o RFC 6350 manda, para a agenda do aparelho não cortar "Silva; Filhos" em "Silva". Ao abrir o arquivo no celular, o sistema oferece salvar o contato na agenda. Contato anonimizado a pedido não sai (LGPD) e quem não tem nome nem telefone não gera cartão. O botão da ficha é de atendente (agent), como cadastrar contato; a ação em lote é de gerente, o mesmo papel de exportar a base, porque baixar centenas de contatos de uma vez é levar a base em arquivo.
