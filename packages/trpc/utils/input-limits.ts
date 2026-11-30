import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { checkInputShape } from '@documenso/lib/utils/signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-1): refuses a tRPC input whose shape is out of bounds (a huge list,
 * too many values, too deep) before zod parses it. Runs as the first middleware of every procedure.
 */
export const assertTrpcInputShape = async (getRawInput: () => Promise<unknown>) => {
  const check = checkInputShape(await getRawInput());

  if (!check.ok) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: check.reason,
      userMessage: check.reason,
      statusCode: 400,
    });
  }
};

export { installBoundedZodErrorMessage } from '@documenso/lib/utils/bounded-zod-error';
