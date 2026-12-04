/**
 * Textos dos ATALHOS EXTERNOS NO MENU: a seção "Atalhos no menu" de
 * `/admin/marca`, as mensagens da ação `updateAtalhosDoMenu` e o grupo do menu
 * lateral. Módulo próprio, espalhado no dicionário, para não mexer no
 * `dicionario.ts` além de uma linha. O NOME de cada atalho é dado, não texto da
 * interface: nunca passa por aqui.
 */
export const TEXTOS_ATALHOS_EXTERNOS = {
  "Atalhos": { es: "Accesos directos" },
  "(abre em nova aba)": { es: "(se abre en una pestaña nueva)" },
  "Atalhos no menu": { es: "Accesos directos en el menú" },
  "Até 3 links que aparecem no menu lateral de todas as empresas desta instalação e abrem em nova aba. Servem para levar ao outro sistema que você vende junto, a uma central de ajuda ou a um portal de faturas.": {
    es: "Hasta 3 enlaces que aparecen en el menú lateral de todas las empresas de esta instalación y se abren en una pestaña nueva. Sirven para llevar al otro sistema que vendes junto, a un centro de ayuda o a un portal de facturas.",
  },
  "Nenhum atalho. O menu fica como está.": { es: "Ningún acceso directo. El menú queda como está." },
  "Nome no menu": { es: "Nombre en el menú" },
  "Endereço (https://)": { es: "Dirección (https://)" },
  "Abre em": { es: "Abre en" },
  "Este endereço fica visível a todas as pessoas de todas as empresas.": {
    es: "Esta dirección queda visible para todas las personas de todas las empresas.",
  },
  "Remover": { es: "Quitar" },
  "Adicionar atalho": { es: "Agregar acceso directo" },
  "Salvar atalhos": { es: "Guardar accesos directos" },
  "Atalhos do menu salvos.": { es: "Accesos directos del menú guardados." },
  "Confira os atalhos marcados.": { es: "Revisa los accesos directos marcados." },
  "Envie a lista de atalhos.": { es: "Envía la lista de accesos directos." },
  "Não foi possível gravar os atalhos no banco da instalação.": {
    es: "No se pudieron guardar los accesos directos en la base de la instalación.",
  },
  "Informe o nome do atalho.": { es: "Indica el nombre del acceso directo." },
  "O nome tem no máximo 24 caracteres.": { es: "El nombre tiene como máximo 24 caracteres." },
  "O nome tem um caractere invisível ou de controle.": { es: "El nombre tiene un carácter invisible o de control." },
  "O endereço tem no máximo 2048 caracteres.": { es: "La dirección tiene como máximo 2048 caracteres." },
  "O endereço não pode ter espaços nem caracteres de controle.": {
    es: "La dirección no puede tener espacios ni caracteres de control.",
  },
  "Endereço inválido. Use https://…": { es: "Dirección no válida. Usa https://…" },
  "O endereço precisa começar com https://": { es: "La dirección tiene que empezar con https://" },
  "O endereço não pode ter usuário nem senha.": { es: "La dirección no puede tener usuario ni contraseña." },
  "O endereço não pode ter # (fragmento).": { es: "La dirección no puede tener # (fragmento)." },
  "No máximo 3 atalhos.": { es: "Como máximo 3 accesos directos." },
  "Há atalhos com o mesmo nome.": { es: "Hay accesos directos con el mismo nombre." },
} as const;
