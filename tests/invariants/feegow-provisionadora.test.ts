import { moldeDeProvisionadora } from "./molde-de-provisionadora";

const tabelas = ["feegow_conexoes", "feegow_recibos", "feegow_cadastros"];

moldeDeProvisionadora({ modulo: "feegow", tabelas, protecaoPropria: tabelas });
