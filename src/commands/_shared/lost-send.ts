import { NetworkError, ServerError } from "../../lib/errors.js";

/** Without a clear answer the platform may have taken the message and started a paid run. */
export function mayHaveArrived(err: unknown): boolean {
	return err instanceof NetworkError || err instanceof ServerError;
}

/** Rethrows the error of a failed send. If the message may have arrived, the user is told to look before sending again. */
export function rethrowSendError(suggestion: string): (err: unknown) => never {
	return (err) => {
		throw mayHaveArrived(err) ? Object.assign(err as Error, { suggestion }) : err;
	};
}
