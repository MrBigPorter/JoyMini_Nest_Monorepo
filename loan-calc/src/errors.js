/** Error type used for all invalid loan inputs and unsatisfiable calculations. */
export class FinanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FinanceError';
    this.code = code;
  }
}
