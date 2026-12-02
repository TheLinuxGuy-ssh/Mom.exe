/**
 * Makes the key pair background push needs, and prints what to do with it.
 *
 *   npm run gen-vapid
 *   npm run gen-vapid -- mailto:you@example.com
 *
 * Prints only. Nothing is written to disk and nothing is sent anywhere: the private key is a
 * secret, and the safest place for it is the one it is about to be pasted into.
 */
import { generateVapid, instructions } from './gen-vapid-lib';

const subject = process.argv.slice(2).find((arg) => !arg.startsWith('-'));
const keys = await generateVapid();
console.log(instructions(keys, subject));
