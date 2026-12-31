/** ADR-0002: as tabelas da hotelaria só nascem quando o dono instala o módulo (migration 9636). */
import { moldeDeProvisionadora } from "./molde-de-provisionadora";
const TABELAS = ["hotelaria_propriedades", "hotelaria_reservas", "hotelaria_recebimentos"];
moldeDeProvisionadora({ modulo: "hotelaria", tabelas: TABELAS, protecaoPropria: TABELAS });
