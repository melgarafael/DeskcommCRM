/**
 * O que pode dar errado ao falar com a loja, em frase de quem opera. Puro: o
 * servidor grava a frase em `last_test_error` e a tela a traduz.
 */
export const FRASE_DA_FALHA = {
  loja_inalcancavel:
    "O CRM não conseguiu falar com a loja. Confira o endereço e se o site bloqueia acessos de fora.",
  endereco_redireciona:
    "A loja redireciona para outro endereço. Use o endereço final, com ou sem www.",
  chave_recusada:
    "A loja recusou a chave. Confira a chave e o segredo, e se o usuário dela administra a loja.",
  api_nao_encontrada:
    "Não há API do WooCommerce neste endereço. Confira a pasta da loja e os links permanentes do WordPress.",
  loja_com_erro: "A loja respondeu com erro. Tente de novo em alguns minutos.",
  resposta_invalida: "A loja respondeu algo que não é a API do WooCommerce. Confira o endereço.",
} as const;

export type FalhaDaLoja = keyof typeof FRASE_DA_FALHA;

export const AVISO_LOJA_SEM_PRODUTOS =
  "A chave funciona, mas a loja não tem nenhum produto publicado para o assistente mostrar.";
