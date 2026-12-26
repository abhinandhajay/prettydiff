export function usageError(
    io: { stderr: (text: string) => void },
    message: string,
    command: string,
): number {
    io.stderr(`prettydiff: ${message}\nRun "${command} --help" for usage.\n`);
    return 2;
}
