type Row = Record<string, unknown>;

/** PostgREST applies embedded filters to the same related sale before checking sales=is.null. */
export class AppointmentSales {
  private readonly filters: Array<(sale: Row) => boolean> = [];

  addFilter(column: string, matches: (value: unknown) => boolean): void {
    const field = column.slice("sales.".length);
    this.filters.push((sale) => matches(sale[field]));
  }

  hasNone(appointment: Row, sales: Row[]): boolean {
    return !sales.some(
      (sale) => sale.appointment_id === appointment.id && this.filters.every((matches) => matches(sale)),
    );
  }
}
