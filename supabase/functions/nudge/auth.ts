/**
 * Whether two secrets are the same, without telling the caller how close a wrong guess came.
 *
 * Comparing the secrets themselves stops at the first byte that differs, and how long that took is
 * a signal. Hashing both first makes the two sides the same length whatever was sent, and the
 * comparison then touches every byte whatever they hold.
 */
export async function secretsMatch(given: string, expected: string): Promise<boolean> {
	const bytes = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest('SHA-256', bytes.encode(given)),
		crypto.subtle.digest('SHA-256', bytes.encode(expected))
	]);
	const x = new Uint8Array(a);
	const y = new Uint8Array(b);
	let difference = 0;
	for (let i = 0; i < x.length; i++) difference |= x[i]! ^ y[i]!;
	return difference === 0;
}
